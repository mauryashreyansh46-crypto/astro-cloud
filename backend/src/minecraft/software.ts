import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../utils/logger';
import { ensureJavaRuntime } from './java';

import { sanitizeJarFilename } from '../utils/networkSafety';

export type SupportedSoftware =
    | 'paper'
    | 'purpur'
    | 'leaf'
    | 'pufferfish'
    | 'folia'
    | 'spigot'
    | 'vanilla'
    | 'fabric'
    | 'quilt'
    | 'forge'
    | 'neoforge'
    | 'arclight'
    | 'mohist'
    | 'velocity'
    | 'bungeecord';

export interface InstallOptions {
    serverDir: string;
    software: SupportedSoftware;
    mcVersion: string;
    jarFile: string;
    buildNumber?: string;
    loaderVersion?: string;
    forgeVersion?: string;
    neoforgeVersion?: string;
    serverPort: number;
    serverName: string;
    acceptEula?: boolean;
    onLog?: (line: string) => void;
}

const USER_AGENT = 'AstroCloud-Panel/4.0.0 (https://github.com/mauryashreyansh46-crypto/astro-cloud)';

async function fetchJson<T = any>(url: string): Promise<T> {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return (await res.json()) as T;
}

async function fetchText(url: string): Promise<string> {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return await res.text();
}

async function downloadFileVerified(
    url: string,
    destPath: string,
    expectedHash?: { algorithm: 'sha256' | 'sha1' | 'md5'; digest: string },
    onLog?: (line: string) => void
): Promise<void> {
    onLog?.(`Downloading ${url}`);
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
    if (!res.ok) {
        throw new Error(`Download failed (${res.status}) from ${url}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());

    if (expectedHash && expectedHash.digest) {
        const actual = crypto.createHash(expectedHash.algorithm).update(buf).digest('hex').toLowerCase();
        if (actual !== expectedHash.digest.toLowerCase()) {
            throw new Error(
                `Checksum mismatch (${expectedHash.algorithm}): expected ${expectedHash.digest}, got ${actual}`
            );
        }
        onLog?.(`Verified ${expectedHash.algorithm.toUpperCase()} checksum: ${actual}`);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(destPath)) {
        fs.copyFileSync(destPath, `${destPath}.old`);
    }
    fs.writeFileSync(destPath, buf);
}

async function runJavaCommand(javaPath: string, args: string[], cwd: string, onLog?: (line: string) => void): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const proc = spawn(javaPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        proc.stdout.on('data', (chunk) => {
            for (const line of chunk.toString().split(/\r?\n/)) {
                if (line.trim()) onLog?.(line);
            }
        });
        proc.stderr.on('data', (chunk) => {
            for (const line of chunk.toString().split(/\r?\n/)) {
                if (line.trim()) onLog?.(line);
            }
        });
        proc.on('error', reject);
        proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Java installer exited with code ${code}`));
        });
    });
}

export function writeServerProperties(serverDir: string, port: number, motd: string): void {
    const propsPath = path.join(serverDir, 'server.properties');
    const defaults: Record<string, string> = {
        'server-ip': '0.0.0.0',
        'server-port': String(port),
        'query.port': String(port),
        motd: motd || 'A Minecraft Server',
        'enable-query': 'false',
        'max-players': '20',
        'online-mode': 'true',
        'enforce-secure-profile': 'false',
        'view-distance': '8',
        'simulation-distance': '6',
        'sync-chunk-writes': 'false',
        'network-compression-threshold': '256',
        'use-native-transport': 'true',
        'entity-broadcast-range-percentage': '80',
    };

    let existingRaw = '';
    let existingLines: string[] = [];
    const exists = fs.existsSync(propsPath);
    if (exists) {
        existingRaw = fs.readFileSync(propsPath, 'utf8');
        existingLines = existingRaw.split(/\r?\n/);
    }

    const updatedKeys = new Set<string>();
    const outLines = existingLines.map((line) => {
        if (!line || line.trim().startsWith('#') || !line.includes('=')) return line;
        const eqIdx = line.indexOf('=');
        const key = line.slice(0, eqIdx).trim();
        if (key === 'server-ip' || key === 'server-port' || key === 'query.port') {
            updatedKeys.add(key);
            return `${key}=${defaults[key]}`;
        }
        updatedKeys.add(key);
        return line;
    });

    for (const [k, v] of Object.entries(defaults)) {
        if (!updatedKeys.has(k)) {
            outLines.push(`${k}=${v}`);
        }
    }

    const nextContent =
        outLines.filter((l, idx) => idx === 0 || l !== '' || idx < outLines.length - 1).join('\n') + '\n';
    if (!exists || nextContent !== existingRaw) {
        fs.writeFileSync(propsPath, nextContent);
    }
}

export function writeEulaFile(serverDir: string, accepted = true): void {
    const eulaPath = path.join(serverDir, 'eula.txt');
    const content = [
        '# By changing the setting below to TRUE you are indicating your agreement to our Mojang EULA (https://aka.ms/MinecraftEULA).',
        `# Generated by Pterodactyl Node.js Panel on ${new Date().toISOString()}`,
        `eula=${accepted ? 'true' : 'false'}`,
        '',
    ].join('\n');
    fs.writeFileSync(eulaPath, content);
}

async function installPaperLike(project: 'paper' | 'folia' | 'velocity', opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const projData = await fetchJson<{ versions: Record<string, string[]> }>(
        `https://fill.papermc.io/v3/projects/${project}`
    );
    const allVersions = Object.values(projData.versions || {}).flat();
    if (allVersions.length === 0) throw new Error(`No ${project} versions returned from PaperMC Fill v3 API`);

    const stableVersions = allVersions.filter((v) => !/-(rc|pre|snapshot)/i.test(v));
    const latestStable = stableVersions[0] || allVersions[0];

    let mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : latestStable;
    if (!allVersions.includes(mcVersion)) {
        log?.(`Requested ${project} version ${mcVersion} not found; using latest ${latestStable}`);
        mcVersion = latestStable;
    }

    const builds = await fetchJson<
        Array<{
            id: number;
            channel?: string;
            downloads?: Record<string, { name: string; url: string; checksums?: { sha256?: string } }>;
        }>
    >(`https://fill.papermc.io/v3/projects/${project}/versions/${encodeURIComponent(mcVersion)}/builds`);
    if (!Array.isArray(builds) || builds.length === 0) {
        throw new Error(`No builds available for ${project} ${mcVersion}`);
    }

    let selectedBuild = builds.find((b) => b.channel === 'STABLE') || builds[0];
    if (opts.buildNumber && opts.buildNumber !== 'latest') {
        const requestedId = Number(opts.buildNumber);
        const match = builds.find((b) => b.id === requestedId);
        if (match) selectedBuild = match;
    }

    const dl = selectedBuild.downloads?.['server:default'] || Object.values(selectedBuild.downloads || {})[0];
    if (!dl || !dl.url) {
        throw new Error(`No server download artifact found for ${project} ${mcVersion} build #${selectedBuild.id}`);
    }

    const destPath = path.join(opts.serverDir, opts.jarFile || 'server.jar');
    await downloadFileVerified(
        dl.url,
        destPath,
        dl.checksums?.sha256 ? { algorithm: 'sha256', digest: dl.checksums.sha256 } : undefined,
        log
    );
    return mcVersion;
}

async function installPurpur(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const projData = await fetchJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur');
    const versions = projData.versions || [];
    if (versions.length === 0) throw new Error('No Purpur versions returned from API');

    let mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : versions[versions.length - 1];
    if (!versions.includes(mcVersion)) {
        mcVersion = versions[versions.length - 1];
    }

    const verData = await fetchJson<{ builds: { latest: string; all: string[] } }>(
        `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}`
    );
    const buildId =
        opts.buildNumber && opts.buildNumber !== 'latest' && verData.builds.all.includes(opts.buildNumber)
            ? opts.buildNumber
            : verData.builds.latest;

    const buildInfo = await fetchJson<{ md5: string }>(
        `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}/${encodeURIComponent(buildId)}`
    );
    const url = `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}/${encodeURIComponent(buildId)}/download`;
    const destPath = path.join(opts.serverDir, opts.jarFile || 'server.jar');
    await downloadFileVerified(url, destPath, { algorithm: 'md5', digest: buildInfo.md5 }, log);
    return mcVersion;
}

async function installVanilla(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const manifest = await fetchJson<{
        latest: { release: string };
        versions: Array<{ id: string; url: string }>;
    }>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');

    const targetId = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : manifest.latest.release;
    const entry = manifest.versions.find((v) => v.id === targetId) || manifest.versions.find((v) => v.id === manifest.latest.release);
    if (!entry) throw new Error(`Vanilla version ${targetId} not found in Mojang manifest`);

    const pkg = await fetchJson<{ downloads: { server?: { url: string; sha1: string } } }>(entry.url);
    if (!pkg.downloads.server) {
        throw new Error(`No server download available for Vanilla ${entry.id}`);
    }
    const destPath = path.join(opts.serverDir, opts.jarFile || 'server.jar');
    await downloadFileVerified(
        pkg.downloads.server.url,
        destPath,
        { algorithm: 'sha1', digest: pkg.downloads.server.sha1 },
        log
    );
    return entry.id;
}

async function installFabric(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const gameVersions = await fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.fabricmc.net/v2/versions/game');
    const stableGames = gameVersions.filter((g) => g.stable);
    const mcVersion =
        opts.mcVersion && opts.mcVersion !== 'latest' && gameVersions.some((g) => g.version === opts.mcVersion)
            ? opts.mcVersion
            : stableGames[0]?.version || gameVersions[0]?.version;

    const loaders = await fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.fabricmc.net/v2/versions/loader');
    const loaderVer =
        opts.loaderVersion && opts.loaderVersion !== 'latest' && loaders.some((l) => l.version === opts.loaderVersion)
            ? opts.loaderVersion
            : loaders.find((l) => l.stable)?.version || loaders[0]?.version;

    const installers = await fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.fabricmc.net/v2/versions/installer');
    const installerVer = installers.find((i) => i.stable)?.version || installers[0]?.version;

    if (!mcVersion || !loaderVer || !installerVer) {
        throw new Error('Could not resolve Fabric version metadata');
    }

    const url = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(
        loaderVer
    )}/${encodeURIComponent(installerVer)}/server/jar`;
    const destPath = path.join(opts.serverDir, opts.jarFile || 'fabric-server-launch.jar');
    await downloadFileVerified(url, destPath, undefined, log);
    return mcVersion;
}

async function installForge(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const promoData = await fetchJson<{ promos: Record<string, string> }>(
        'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'
    );
    let mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : '1.20.1';
    let forgeVer = opts.forgeVersion && opts.forgeVersion !== 'recommended' && opts.forgeVersion !== 'latest' ? opts.forgeVersion : '';

    if (!forgeVer) {
        forgeVer = promoData.promos[`${mcVersion}-recommended`] || promoData.promos[`${mcVersion}-latest`] || '';
    }
    if (!forgeVer) {
        // Pick newest recommended version from promotions
        const keys = Object.keys(promoData.promos).filter((k) => k.endsWith('-recommended'));
        const latestKey = keys[keys.length - 1];
        if (!latestKey) throw new Error('Could not resolve Forge version');
        mcVersion = latestKey.replace(/-recommended$/, '');
        forgeVer = promoData.promos[latestKey];
    }

    const fullVer = `${mcVersion}-${forgeVer}`;
    const installerUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${fullVer}/forge-${fullVer}-installer.jar`;
    const installerPath = path.join(opts.serverDir, `forge-${fullVer}-installer.jar`);
    await downloadFileVerified(installerUrl, installerPath, undefined, log);

    const javaSel = await ensureJavaRuntime({ mcVersion }, log);
    if (!javaSel.runtime || !javaSel.compatible) {
        throw new Error(javaSel.reason || 'Compatible Java runtime required to run Forge installer');
    }

    log?.(`Running Forge installer with Java ${javaSel.runtime.majorVersion}...`);
    await runJavaCommand(javaSel.runtime.path, ['-jar', installerPath, '--installServer'], opts.serverDir, log);
    fs.rmSync(installerPath, { force: true });

    // Create compatibility shim or note unix_args.txt
    const unixArgs = path.join(opts.serverDir, 'libraries/net/minecraftforge/forge', fullVer, 'unix_args.txt');
    const serverJarDest = path.join(opts.serverDir, opts.jarFile || 'server.jar');
    if (!fs.existsSync(serverJarDest) && !fs.existsSync(unixArgs)) {
        const files = fs.readdirSync(opts.serverDir);
        const foundJar = files.find((f) => f.startsWith(`forge-${fullVer}`) && f.endsWith('.jar') && !f.includes('installer'));
        if (foundJar) {
            fs.copyFileSync(path.join(opts.serverDir, foundJar), serverJarDest);
        }
    }
    return mcVersion;
}

async function installNeoForge(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    const versions = Array.from(xml.matchAll(/<version>([^<]+)<\/version>/g)).map((m) => m[1]);
    if (versions.length === 0) throw new Error('No NeoForge versions found in NeoForged Maven');

    let selected = opts.neoforgeVersion && opts.neoforgeVersion !== 'latest' ? opts.neoforgeVersion : '';
    if (!selected && opts.mcVersion && opts.mcVersion !== 'latest') {
        const prefix = opts.mcVersion.replace(/^1\./, '');
        const matching = versions.filter((v) => v.startsWith(prefix));
        selected = matching[matching.length - 1] || '';
    }
    if (!selected) {
        selected = versions[versions.length - 1];
    }

    const installerUrl = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${selected}/neoforge-${selected}-installer.jar`;
    const installerPath = path.join(opts.serverDir, `neoforge-${selected}-installer.jar`);
    await downloadFileVerified(installerUrl, installerPath, undefined, log);

    const javaSel = await ensureJavaRuntime({ mcVersion: opts.mcVersion }, log);
    if (!javaSel.runtime || !javaSel.compatible) {
        throw new Error(javaSel.reason || 'Compatible Java runtime required to run NeoForge installer');
    }

    log?.(`Running NeoForge installer (${selected})...`);
    await runJavaCommand(javaSel.runtime.path, ['-jar', installerPath, '--installServer'], opts.serverDir, log);
    fs.rmSync(installerPath, { force: true });
    return opts.mcVersion || 'latest';
}

async function installSpigot(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const buildDir = path.join(opts.serverDir, '.spigot-buildtools');
    fs.mkdirSync(buildDir, { recursive: true });
    const btJar = path.join(buildDir, 'BuildTools.jar');
    await downloadFileVerified(
        'https://hub.spigotmc.org/jenkins/job/BuildTools/lastSuccessfulBuild/artifact/target/BuildTools.jar',
        btJar,
        undefined,
        log
    );

    const mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : 'latest';
    const javaSel = await ensureJavaRuntime({ mcVersion }, log);
    if (!javaSel.runtime || !javaSel.compatible) {
        throw new Error(javaSel.reason || 'Compatible Java runtime required for Spigot BuildTools');
    }

    log?.(`Compiling Spigot (${mcVersion}) via official BuildTools...`);
    await runJavaCommand(javaSel.runtime.path, ['-Xmx1024M', '-jar', btJar, '--rev', mcVersion], buildDir, log);

    const builtFiles = fs.readdirSync(buildDir).filter((f) => /^spigot-.*\.jar$/.test(f));
    if (builtFiles.length === 0) {
        throw new Error('BuildTools completed but no spigot-*.jar artifact was produced');
    }
    fs.copyFileSync(path.join(buildDir, builtFiles[0]), path.join(opts.serverDir, opts.jarFile || 'spigot.jar'));
    fs.rmSync(buildDir, { recursive: true, force: true });
    return mcVersion;
}

async function installLeaf(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    // Try Leaf Fill v3 API first (with descriptive User-Agent), fall back to v2 API
    try {
        const projData = await fetchJson<{ versions: Record<string, string[]> }>('https://dl.leafmc.one/v3/projects/leaf');
        const allVersions = Object.values(projData.versions || {}).flat();
        if (allVersions.length > 0) {
            const stable = allVersions.filter((v) => !/-(rc|pre|snapshot)/i.test(v));
            const latest = stable[0] || allVersions[0];
            const mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' && allVersions.includes(opts.mcVersion) ? opts.mcVersion : latest;
            const builds = await fetchJson<Array<{ id: number; channel?: string; downloads?: Record<string, { url: string; checksums?: { sha256?: string } }> }>>(
                `https://dl.leafmc.one/v3/projects/leaf/versions/${encodeURIComponent(mcVersion)}/builds`
            );
            const picked = builds.find((b) => b.channel === 'STABLE') || builds[0];
            const dl = picked?.downloads?.['server:default'] || (picked?.downloads ? Object.values(picked.downloads)[0] : undefined);
            if (dl?.url) {
                const destPath = path.join(opts.serverDir, opts.jarFile || 'server.jar');
                await downloadFileVerified(dl.url, destPath, dl.checksums?.sha256 ? { algorithm: 'sha256', digest: dl.checksums.sha256 } : undefined, log);
                return mcVersion;
            }
        }
    } catch {
        // fallback to Leaf v2
    }

    const v2Proj = await fetchJson<{ versions: string[] }>('https://api.leafmc.one/v2/projects/leaf');
    const versions = v2Proj.versions || [];
    if (versions.length === 0) throw new Error('No Leaf versions returned from LeafMC API');
    const latest = versions[versions.length - 1];
    const mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' && versions.includes(opts.mcVersion) ? opts.mcVersion : latest;
    const bData = await fetchJson<{ builds: number[] }>(`https://api.leafmc.one/v2/projects/leaf/versions/${encodeURIComponent(mcVersion)}`);
    const latestBuild = bData.builds?.[bData.builds.length - 1];
    if (!latestBuild) throw new Error(`No builds available for Leaf ${mcVersion}`);
    const info = await fetchJson<{ downloads?: { primary?: { name: string; sha256?: string } } }>(
        `https://api.leafmc.one/v2/projects/leaf/versions/${encodeURIComponent(mcVersion)}/builds/${latestBuild}`
    );
    const fileName = info.downloads?.primary?.name || `leaf-${mcVersion}-${latestBuild}.jar`;
    const url = `https://api.leafmc.one/v2/projects/leaf/versions/${encodeURIComponent(mcVersion)}/builds/${latestBuild}/downloads/${encodeURIComponent(fileName)}`;
    await downloadFileVerified(
        url,
        path.join(opts.serverDir, opts.jarFile || 'server.jar'),
        info.downloads?.primary?.sha256 ? { algorithm: 'sha256', digest: info.downloads.primary.sha256 } : undefined,
        log
    );
    return mcVersion;
}

async function installPufferfish(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const target = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : '1.21';
    const minorMatch = target.match(/^(\d+\.\d+)/);
    const minor = minorMatch ? minorMatch[1] : '1.21';
    const jobUrl = `https://ci.pufferfish.host/job/Pufferfish-${encodeURIComponent(minor)}/lastSuccessfulBuild/api/json`;
    const build = await fetchJson<{ url?: string; artifacts?: Array<{ fileName: string; relativePath: string }> }>(jobUrl);
    const jarArt = (build.artifacts || []).find((a) => a.fileName.endsWith('.jar')) || build.artifacts?.[0];
    if (!build.url || !jarArt) {
        throw new Error(`No Pufferfish build found for Minecraft ${minor}`);
    }
    const base = build.url.endsWith('/') ? build.url : `${build.url}/`;
    await downloadFileVerified(`${base}artifact/${jarArt.relativePath}`, path.join(opts.serverDir, opts.jarFile || 'server.jar'), undefined, log);
    return target;
}

async function installQuilt(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const gameVersions = await fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.quiltmc.org/v3/versions/game');
    const stableGames = gameVersions.filter((g) => g.stable);
    const targetMc =
        opts.mcVersion && opts.mcVersion !== 'latest' && gameVersions.some((g) => g.version === opts.mcVersion)
            ? opts.mcVersion
            : stableGames[0]?.version || gameVersions[0]?.version || '1.21.4';
    const loaders = await fetchJson<Array<{ version: string }>>('https://meta.quiltmc.org/v3/versions/loader');
    const loaderVer = opts.loaderVersion || loaders[0]?.version;
    if (!loaderVer) throw new Error('No Quilt loader version found');
    const installers = await fetchJson<Array<{ version: string; url: string }>>('https://meta.quiltmc.org/v3/versions/installer');
    const inst = installers[0];
    if (!inst?.url) throw new Error('No Quilt installer URL returned by meta.quiltmc.org');

    const instPath = path.join(opts.serverDir, 'quilt-installer.jar');
    await downloadFileVerified(inst.url, instPath, undefined, log);
    const javaCheck = await ensureJavaRuntime({ requestedImage: 'java:auto', mcVersion: targetMc }, log);
    log?.(`Running Quilt server installer for MC ${targetMc} (loader ${loaderVer})...`);
    await runJavaCommand(
        javaCheck.runtime.path,
        ['-jar', 'quilt-installer.jar', 'install', 'server', targetMc, loaderVer, '--download-server', '--install-dir=.'],
        opts.serverDir,
        log
    );
    const launchJar = path.join(opts.serverDir, 'quilt-server-launch.jar');
    const targetJar = path.join(opts.serverDir, opts.jarFile || 'server.jar');
    if (fs.existsSync(launchJar) && path.resolve(launchJar) !== path.resolve(targetJar)) {
        // Preserve vanilla server.jar referenced by quilt-server-launcher.properties if overwriting server.jar
        if (path.basename(targetJar) === 'server.jar' && fs.existsSync(targetJar)) {
            const vanillaDest = path.join(opts.serverDir, 'quilt-vanilla-server.jar');
            fs.renameSync(targetJar, vanillaDest);
            fs.writeFileSync(path.join(opts.serverDir, 'quilt-server-launcher.properties'), 'serverJar=quilt-vanilla-server.jar\n');
        }
        fs.copyFileSync(launchJar, targetJar);
    }
    fs.rmSync(instPath, { force: true });
    return targetMc;
}

async function installBungeeCord(opts: InstallOptions): Promise<string> {
    const url = 'https://ci.md-5.net/job/BungeeCord/lastSuccessfulBuild/artifact/bootstrap/target/BungeeCord.jar';
    await downloadFileVerified(url, path.join(opts.serverDir, opts.jarFile || 'server.jar'), undefined, opts.onLog);
    return 'latest';
}

async function installMohist(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    let versions: string[] = ['1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2'];
    try {
        const data = await fetchJson<any>('https://api.mohistmc.com/project/mohist/versions');
        const list = Array.isArray(data) ? data.map((v: any) => (typeof v === 'string' ? v : v?.name || v?.version)).filter(Boolean) : [];
        if (list.length > 0) versions = list.reverse();
    } catch {
        // use known fallback versions
    }
    const mcVersion = opts.mcVersion && opts.mcVersion !== 'latest' && versions.includes(opts.mcVersion) ? opts.mcVersion : versions[0];
    const url = `https://api.mohistmc.com/project/mohist/${encodeURIComponent(mcVersion)}/builds/latest/download`;
    await downloadFileVerified(url, path.join(opts.serverDir, opts.jarFile || 'server.jar'), undefined, log);
    return mcVersion;
}

async function installArclight(opts: InstallOptions): Promise<string> {
    const log = opts.onLog;
    const releases = await fetchJson<Array<{ tag_name: string; assets: Array<{ name: string; browser_download_url: string }> }>>(
        'https://api.github.com/repos/IzzelAliz/Arclight/releases?per_page=25'
    );
    const wanted = opts.mcVersion && opts.mcVersion !== 'latest' ? opts.mcVersion : '';
    let pickedAsset: { name: string; browser_download_url: string } | undefined;
    let pickedVersion = wanted || 'latest';

    for (const rel of releases) {
        const jars = (rel.assets || []).filter((a) => a.name.endsWith('.jar') && !/sources|javadoc|dev/i.test(a.name));
        if (wanted) {
            const match = jars.find((a) => a.name.includes(`-${wanted}-`) || a.name.includes(wanted));
            if (match) {
                pickedAsset = match;
                pickedVersion = wanted;
                break;
            }
        } else if (jars.length > 0) {
            pickedAsset = jars.find((a) => /forge|neoforge/i.test(a.name)) || jars[0];
            const vm = pickedAsset.name.match(/(\d+\.\d+(?:\.\d+)?)/);
            if (vm) pickedVersion = vm[1];
            break;
        }
    }
    if (!pickedAsset) {
        throw new Error(`No Arclight JAR release found for Minecraft ${wanted || 'latest'}`);
    }
    await downloadFileVerified(pickedAsset.browser_download_url, path.join(opts.serverDir, opts.jarFile || 'server.jar'), undefined, log);
    return pickedVersion;
}

export async function installMinecraftServer(opts: InstallOptions): Promise<{ installedMcVersion: string }> {
    const safeOpts: InstallOptions = {
        ...opts,
        jarFile: sanitizeJarFilename(opts.jarFile, 'server.jar'),
    };
    fs.mkdirSync(safeOpts.serverDir, { recursive: true });
    const log = safeOpts.onLog;
    log?.(`Starting Minecraft (${safeOpts.software}) installation in ${safeOpts.serverDir}`);
    opts = safeOpts;

    let installedMcVersion = opts.mcVersion || 'latest';

    switch (opts.software) {
        case 'paper':
            installedMcVersion = await installPaperLike('paper', opts);
            break;
        case 'folia':
            installedMcVersion = await installPaperLike('folia', opts);
            break;
        case 'velocity':
            installedMcVersion = await installPaperLike('velocity', opts);
            break;
        case 'purpur':
            installedMcVersion = await installPurpur(opts);
            break;
        case 'leaf':
            installedMcVersion = await installLeaf(opts);
            break;
        case 'pufferfish':
            installedMcVersion = await installPufferfish(opts);
            break;
        case 'vanilla':
            installedMcVersion = await installVanilla(opts);
            break;
        case 'fabric':
            installedMcVersion = await installFabric(opts);
            break;
        case 'quilt':
            installedMcVersion = await installQuilt(opts);
            break;
        case 'forge':
            installedMcVersion = await installForge(opts);
            break;
        case 'neoforge':
            installedMcVersion = await installNeoForge(opts);
            break;
        case 'arclight':
            installedMcVersion = await installArclight(opts);
            break;
        case 'mohist':
            installedMcVersion = await installMohist(opts);
            break;
        case 'spigot':
            installedMcVersion = await installSpigot(opts);
            break;
        case 'bungeecord':
            installedMcVersion = await installBungeeCord(opts);
            break;
        default:
            throw new Error(`Unsupported Minecraft software type: ${opts.software}`);
    }

    const isProxy = opts.software === 'velocity' || opts.software === 'bungeecord';
    if (!isProxy) {
        writeServerProperties(opts.serverDir, opts.serverPort, opts.serverName);
        writeEulaFile(opts.serverDir, opts.acceptEula !== false);
    } else if (opts.software === 'velocity') {
        const velToml = path.join(opts.serverDir, 'velocity.toml');
        if (fs.existsSync(velToml)) {
            const raw = fs.readFileSync(velToml, 'utf8');
            if (/^bind\s*=/m.test(raw)) {
                fs.writeFileSync(velToml, raw.replace(/^bind\s*=.*$/m, `bind = "0.0.0.0:${opts.serverPort}"`));
            }
        }
    }
    log?.(`Minecraft (${opts.software} ${installedMcVersion}) installation complete.`);
    logger.info('Minecraft server installed', { software: opts.software, mcVersion: installedMcVersion, dir: opts.serverDir });

    return { installedMcVersion };
}

export interface SoftwareCatalogItem {
    id: SupportedSoftware;
    name: string;
    category: 'plugins' | 'mods' | 'vanilla' | 'hybrid' | 'proxy';
    description: string;
    versions: string[];
}

const versionCache = new Map<string, { at: number; versions: string[] }>();
const CATALOG_TTL_MS = 10 * 60 * 1000;

const FALLBACK_VERSIONS = [
    '26.3', '1.21.11', '1.21.8', '1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.18.2', '1.16.5', '1.12.2', '1.8.8',
];

export async function fetchVersionsForSoftware(software: SupportedSoftware): Promise<string[]> {
    const cached = versionCache.get(software);
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) {
        return cached.versions;
    }

    let versions: string[] = [];
    try {
        if (software === 'paper' || software === 'folia' || software === 'velocity') {
            const projData = await fetchJson<{ versions: Record<string, string[]> }>(
                `https://fill.papermc.io/v3/projects/${software}`
            );
            versions = Object.values(projData.versions || {})
                .flat()
                .filter((v) => !/-(rc|pre|snapshot)/i.test(v));
        } else if (software === 'purpur') {
            const projData = await fetchJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur');
            versions = [...(projData.versions || [])].reverse();
        } else if (software === 'leaf') {
            try {
                const projData = await fetchJson<{ versions: Record<string, string[]> }>('https://dl.leafmc.one/v3/projects/leaf');
                versions = Object.values(projData.versions || {}).flat();
            } catch {
                const v2 = await fetchJson<{ versions: string[] }>('https://api.leafmc.one/v2/projects/leaf');
                versions = [...(v2.versions || [])].reverse();
            }
        } else if (software === 'pufferfish') {
            versions = ['1.21', '1.20', '1.19', '1.18', '1.17'];
        } else if (software === 'vanilla' || software === 'spigot') {
            const manifest = await fetchJson<{ versions: Array<{ id: string; type: string }> }>(
                'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
            );
            versions = (manifest.versions || []).filter((v) => v.type === 'release').map((v) => v.id).slice(0, 60);
        } else if (software === 'fabric') {
            const gameVersions = await fetchJson<Array<{ version: string; stable: boolean }>>(
                'https://meta.fabricmc.net/v2/versions/game'
            );
            versions = gameVersions.filter((g) => g.stable).map((g) => g.version).slice(0, 60);
        } else if (software === 'quilt') {
            const gameVersions = await fetchJson<Array<{ version: string; stable: boolean }>>(
                'https://meta.quiltmc.org/v3/versions/game'
            );
            versions = gameVersions.filter((g) => g.stable).map((g) => g.version).slice(0, 50);
        } else if (software === 'forge') {
            const promoData = await fetchJson<{ promos: Record<string, string> }>(
                'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'
            );
            const set = new Set<string>();
            for (const key of Object.keys(promoData.promos || {})) {
                const mc = key.replace(/-(recommended|latest)$/, '');
                if (/^\d+\.\d+/.test(mc)) set.add(mc);
            }
            versions = Array.from(set).reverse().slice(0, 45);
        } else if (software === 'neoforge') {
            versions = ['1.21.11', '1.21.8', '1.21.5', '1.21.4', '1.21.3', '1.21.1', '1.21', '1.20.6', '1.20.4'];
        } else if (software === 'mohist') {
            try {
                const data = await fetchJson<any>('https://api.mohistmc.com/project/mohist/versions');
                const list = Array.isArray(data)
                    ? data.map((v: any) => (typeof v === 'string' ? v : v?.name || v?.version)).filter(Boolean)
                    : [];
                versions = list.length > 0 ? list.reverse() : ['1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2'];
            } catch {
                versions = ['1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2'];
            }
        } else if (software === 'arclight') {
            const rels = await fetchJson<Array<{ assets: Array<{ name: string }> }>>(
                'https://api.github.com/repos/IzzelAliz/Arclight/releases?per_page=20'
            );
            const set = new Set<string>();
            for (const r of rels) {
                for (const a of r.assets || []) {
                    const m = a.name.match(/arclight-[a-z]+-(\d+\.\d+(?:\.\d+)?)-/i);
                    if (m) set.add(m[1]);
                }
            }
            versions = set.size > 0 ? Array.from(set) : ['1.21.4', '1.21.1', '1.20.4', '1.20.1', '1.19.4', '1.18.2'];
        } else if (software === 'bungeecord') {
            versions = ['latest'];
        }
    } catch {
        versions = [];
    }

    if (versions.length === 0) {
        versions = software === 'velocity' ? ['latest'] : software === 'bungeecord' ? ['latest'] : [...FALLBACK_VERSIONS];
    }

    versionCache.set(software, { at: Date.now(), versions });
    return versions;
}

export const SOFTWARE_DEFINITIONS: Array<Omit<SoftwareCatalogItem, 'versions'>> = [
    { id: 'paper', name: 'PaperMC', category: 'plugins', description: 'High-performance Spigot fork with async chunk loading & full plugin support.' },
    { id: 'purpur', name: 'Purpur', category: 'plugins', description: 'Drop-in Paper fork with extra gameplay features & low-lag tuning.' },
    { id: 'leaf', name: 'Leaf', category: 'plugins', description: 'Ultra-optimized Paper/Purpur fork built for low CPU & high TPS.' },
    { id: 'pufferfish', name: 'Pufferfish', category: 'plugins', description: 'Lightweight performance-focused Paper fork for SMPs.' },
    { id: 'folia', name: 'Folia', category: 'plugins', description: 'Regionized multithreaded Paper fork for huge player counts.' },
    { id: 'spigot', name: 'Spigot', category: 'plugins', description: 'Classic Bukkit/Spigot server compiled with official BuildTools.' },
    { id: 'vanilla', name: 'Vanilla', category: 'vanilla', description: 'Official unmodded Mojang Minecraft server.' },
    { id: 'fabric', name: 'Fabric', category: 'mods', description: 'Fast, lightweight modern mod loader (Lithium, Sodium, Cobblemon).' },
    { id: 'quilt', name: 'Quilt', category: 'mods', description: 'Modern Fabric-compatible mod loader with extra tooling.' },
    { id: 'forge', name: 'Forge', category: 'mods', description: 'Classic Forge mod loader for popular modpacks.' },
    { id: 'neoforge', name: 'NeoForge', category: 'mods', description: 'Next-gen Forge fork for modern 1.20.4–1.21+ modpacks.' },
    { id: 'arclight', name: 'Arclight', category: 'hybrid', description: 'Run Forge / NeoForge / Fabric mods together with Bukkit/Paper plugins.' },
    { id: 'mohist', name: 'Mohist', category: 'hybrid', description: 'Hybrid Forge mods + Spigot/Bukkit plugins server core.' },
    { id: 'velocity', name: 'Velocity', category: 'proxy', description: 'Modern high-speed PaperMC proxy for linking multi-server networks.' },
    { id: 'bungeecord', name: 'BungeeCord', category: 'proxy', description: 'Classic SpigotMC proxy for lobby + SMP networks.' },
];

