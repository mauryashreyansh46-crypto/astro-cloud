import { ChildProcess, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../database/connection';

const USER_AGENT = 'AstroCloud/2.0 (https://astrocloud.local)';
const MINEKUBE_MODRINTH_PROJECT = 'minekube-connect';

export interface MinekubeStatus {
    installed: boolean;
    enabled: boolean;
    jarFile: string | null;
    endpoint: string | null;
    customName: string | null;
    customDomain: string | null;
    cfTunnelHostname: string | null;
    cfTunnelActive: boolean;
    boreEndpoint: string | null;
    boreActive: boolean;
    configExists: boolean;
    platform: string;
}

const detectedEndpoints = new Map<string, string>();
const cfTunnelProcs = new Map<string, ChildProcess>();
const boreProcs = new Map<string, ChildProcess>();
const boreEndpoints = new Map<string, string>();

function ensureSecureProfileDisabled(serverDir: string): void {
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        if (!fs.existsSync(propsPath)) return;
        let raw = fs.readFileSync(propsPath, 'utf8');
        if (/^enforce-secure-profile=/m.test(raw)) {
            raw = raw.replace(/^enforce-secure-profile=.*$/m, 'enforce-secure-profile=false');
        } else {
            raw += '\nenforce-secure-profile=false\n';
        }
        fs.writeFileSync(propsPath, raw);
    } catch {
        // ignore
    }
}

export function ingestMinekubeLogLine(serverUuid: string, rawLine: string): string | null {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (!line) return null;

    // Minekube Connect logs endpoints like: "Connected to Minekube! Your address: my-server.play.minekube.net"
    // or "endpoint: foo.play.minekube.net"
    const match = line.match(/([a-z0-9][a-z0-9-]*\.play\.minekube\.net)/i);
    if (match) {
        const endpoint = match[1].toLowerCase();
        if (detectedEndpoints.get(serverUuid) !== endpoint) {
            detectedEndpoints.set(serverUuid, endpoint);
            void db
                .execute('UPDATE servers SET minekub_enabled = 1, minekub_endpoint = ? WHERE uuid = ?', [
                    endpoint,
                    serverUuid,
                ])
                .catch(() => {});
        }
        return endpoint;
    }
    return null;
}

function findMinekubeJar(serverDir: string): string | null {
    const pluginsDir = path.join(serverDir, 'plugins');
    if (!fs.existsSync(pluginsDir)) return null;
    const files = fs.readdirSync(pluginsDir);
    const match = files.find((f) => /connect.*\.jar$/i.test(f) || /minekube.*\.jar$/i.test(f));
    return match || null;
}

function readCustomEndpointName(serverDir: string): string | null {
    const cfgPath = path.join(serverDir, 'plugins', 'connect', 'config.yml');
    if (!fs.existsSync(cfgPath)) return null;
    try {
        const raw = fs.readFileSync(cfgPath, 'utf8');
        const m = raw.match(/^\s*endpoint:\s*["']?([a-zA-Z0-9_-]+)["']?/m);
        return m ? m[1] : null;
    } catch {
        return null;
    }
}

export function getMinekubeStatus(
    serverUuid: string,
    serverDir: string,
    softwareType = 'paper',
    dbEndpoint?: string | null,
    dbEnabled?: number,
    customDomain?: string | null,
    cfTunnelHostname?: string | null
): MinekubeStatus {
    const jarFile = findMinekubeJar(serverDir);
    const customName = readCustomEndpointName(serverDir);
    const configExists = fs.existsSync(path.join(serverDir, 'plugins', 'connect', 'config.yml'));
    const liveEndpoint = detectedEndpoints.get(serverUuid) || dbEndpoint || (customName ? `${customName}.play.minekube.net` : null);
    return {
        installed: Boolean(jarFile),
        enabled: Boolean(jarFile) || Boolean(dbEnabled),
        jarFile,
        endpoint: liveEndpoint,
        customName,
        customDomain: customDomain || null,
        cfTunnelHostname: cfTunnelHostname || null,
        cfTunnelActive: cfTunnelProcs.has(serverUuid),
        boreEndpoint: boreEndpoints.get(serverUuid) || null,
        boreActive: boreProcs.has(serverUuid),
        configExists,
        platform: softwareType,
    };
}

export async function ensureMinekubeAutoInstalled(
    serverUuid: string,
    serverDir: string,
    softwareType = 'paper',
    onLog?: (line: string) => void
): Promise<void> {
    const sw = softwareType.toLowerCase();
    if (!['paper', 'purpur', 'folia', 'spigot', 'velocity', 'bungeecord'].includes(sw)) {
        return;
    }
    if (findMinekubeJar(serverDir)) {
        ensureSecureProfileDisabled(serverDir);
        return;
    }
    try {
        onLog?.('[Astro Cloud] Auto-installing Minekube Connect for instant public IP...');
        const res = await installMinekubeConnect(serverUuid, serverDir, sw);
        onLog?.(`[Astro Cloud] Minekube Connect ready (${res.jarFile}). Public IP will appear in console shortly!`);
    } catch (err) {
        onLog?.(`[Astro Cloud] Minekube auto-install skipped: ${(err as Error).message}`);
    }
}

export async function saveCustomDomain(serverUuid: string, customDomain: string): Promise<void> {
    const clean = customDomain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    await db.execute('UPDATE servers SET custom_domain = ? WHERE uuid = ?', [clean || null, serverUuid]);
}

export async function startServerCfTunnel(serverUuid: string, token: string, hostname: string): Promise<{ active: boolean; hostname: string }> {
    const existing = cfTunnelProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        cfTunnelProcs.delete(serverUuid);
    }
    const cleanHost = hostname.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    await db.execute('UPDATE servers SET cf_tunnel_token = ?, cf_tunnel_hostname = ? WHERE uuid = ?', [
        token.trim(),
        cleanHost || null,
        serverUuid,
    ]);
    if (!token.trim()) {
        return { active: false, hostname: cleanHost };
    }
    const cfBin = fs.existsSync(path.resolve(process.cwd(), 'runtime/bin/cloudflared'))
        ? path.resolve(process.cwd(), 'runtime/bin/cloudflared')
        : 'cloudflared';
    const child = spawn(cfBin, ['tunnel', '--no-autoupdate', 'run', '--token', token.trim()], {
        stdio: 'ignore',
        detached: false,
    });
    child.on('exit', () => {
        cfTunnelProcs.delete(serverUuid);
    });
    cfTunnelProcs.set(serverUuid, child);
    return { active: true, hostname: cleanHost };
}

export async function stopServerCfTunnel(serverUuid: string): Promise<void> {
    const existing = cfTunnelProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        cfTunnelProcs.delete(serverUuid);
    }
    await db.execute('UPDATE servers SET cf_tunnel_token = NULL WHERE uuid = ?', [serverUuid]);
}

async function ensureBoreBinary(): Promise<string> {
    if (process.platform === 'win32') return 'bore';
    const binDir = path.resolve(process.cwd(), 'runtime/bin');
    const borePath = path.join(binDir, 'bore');
    if (fs.existsSync(borePath)) return borePath;
    fs.mkdirSync(binDir, { recursive: true });
    const arch = process.arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl';
    const url = `https://github.com/ekzhang/bore/releases/download/v0.6.0/bore-v0.6.0-${arch}.tar.gz`;
    const tgz = path.join(binDir, 'bore.tar.gz');
    execSync(`curl -fsSL "${url}" -o "${tgz}" && tar -xzf "${tgz}" -C "${binDir}" && rm -f "${tgz}" && chmod +x "${borePath}"`, { stdio: 'ignore' });
    return borePath;
}

export async function startCrackedBoreTunnel(serverUuid: string, port: number): Promise<{ active: boolean; endpoint: string | null }> {
    const existing = boreProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        boreProcs.delete(serverUuid);
    }
    const boreBin = await ensureBoreBinary();
    const child = spawn(boreBin, ['local', String(port), '--to', 'bore.pub'], { stdio: ['ignore', 'pipe', 'pipe'] });
    boreProcs.set(serverUuid, child);

    const detected = await new Promise<string | null>((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
            if (!done) {
                done = true;
                resolve(boreEndpoints.get(serverUuid) || null);
            }
        }, 8000);
        const onData = (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            const m = text.match(/bore\.pub:(\d+)/i);
            if (m && !done) {
                done = true;
                clearTimeout(timer);
                const ep = `bore.pub:${m[1]}`;
                boreEndpoints.set(serverUuid, ep);
                resolve(ep);
            }
        };
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.on('exit', () => {
            boreProcs.delete(serverUuid);
            boreEndpoints.delete(serverUuid);
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(null);
            }
        });
    });

    return { active: boreProcs.has(serverUuid), endpoint: detected };
}

export function stopCrackedBoreTunnel(serverUuid: string): void {
    const existing = boreProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        boreProcs.delete(serverUuid);
    }
    boreEndpoints.delete(serverUuid);
}

export async function installMinekubeConnect(
    serverUuid: string,
    serverDir: string,
    softwareType = 'paper',
    customEndpoint?: string
): Promise<{ jarFile: string; endpointHint: string | null }> {
    const pluginsDir = path.join(serverDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });

    const res = await fetch(`https://api.modrinth.com/v2/project/${MINEKUBE_MODRINTH_PROJECT}/version`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`Modrinth API returned HTTP ${res.status} while fetching Minekube Connect`);
    }
    const versions = (await res.json()) as Array<{
        loaders?: string[];
        files?: Array<{ url: string; filename: string; primary?: boolean }>;
    }>;

    const sw = softwareType.toLowerCase();
    const targetLoader = sw === 'velocity' ? 'velocity' : sw === 'bungeecord' ? 'bungeecord' : 'paper';

    const matchedVer =
        versions.find((v) => v.loaders?.some((l) => l.toLowerCase() === targetLoader)) ||
        versions.find((v) => v.loaders?.some((l) => ['paper', 'spigot', 'purpur', 'folia', 'bukkit'].includes(l.toLowerCase()))) ||
        versions[0];

    const fileObj = matchedVer?.files?.find((f) => f.primary) || matchedVer?.files?.[0];
    if (!fileObj?.url) {
        throw new Error('Could not find a downloadable Minekube Connect jar from Modrinth.');
    }

    const dlRes = await fetch(fileObj.url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
    if (!dlRes.ok) {
        throw new Error(`Failed to download ${fileObj.filename}: HTTP ${dlRes.status}`);
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());
    const destName = fileObj.filename || 'minekube-connect.jar';
    fs.writeFileSync(path.join(pluginsDir, destName), buf);

    let endpointHint: string | null = null;
    const cleanName = String(customEndpoint || '')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 32);

    if (cleanName) {
        const cfgDir = path.join(pluginsDir, 'connect');
        fs.mkdirSync(cfgDir, { recursive: true });
        const cfgPath = path.join(cfgDir, 'config.yml');
        if (fs.existsSync(cfgPath)) {
            let raw = fs.readFileSync(cfgPath, 'utf8');
            if (/^\s*endpoint:/m.test(raw)) {
                raw = raw.replace(/^\s*endpoint:.*$/m, `endpoint: ${cleanName}`);
            } else {
                raw += `\nendpoint: ${cleanName}\n`;
            }
            fs.writeFileSync(cfgPath, raw);
        } else {
            fs.writeFileSync(cfgPath, `# Generated by Astro Cloud\nendpoint: ${cleanName}\n`);
        }
        endpointHint = `${cleanName}.play.minekube.net`;
        detectedEndpoints.set(serverUuid, endpointHint);
    }

    await db.execute('UPDATE servers SET minekub_enabled = 1, minekub_endpoint = COALESCE(?, minekub_endpoint) WHERE uuid = ?', [
        endpointHint,
        serverUuid,
    ]);
    ensureSecureProfileDisabled(serverDir);

    return { jarFile: destName, endpointHint };
}

export async function removeMinekubeConnect(serverUuid: string, serverDir: string): Promise<void> {
    const jar = findMinekubeJar(serverDir);
    if (jar) {
        fs.rmSync(path.join(serverDir, 'plugins', jar), { force: true });
    }
    detectedEndpoints.delete(serverUuid);
    await db.execute('UPDATE servers SET minekub_enabled = 0, minekub_endpoint = NULL WHERE uuid = ?', [serverUuid]);
}
