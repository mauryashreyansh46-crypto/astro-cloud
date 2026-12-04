import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import { db } from '../database/connection';
import { decryptSecret, encryptSecret } from '../utils/crypto';
import { isValidServerPort, safeFetchBuffer } from '../utils/networkSafety';

const USER_AGENT = 'AstroCloud/4.0 (https://github.com/mauryashreyansh46-crypto/astro-cloud)';
const MINEKUBE_MODRINTH_PROJECT = 'minekube-connect';

export interface MinekubeDiagnostics {
    onlineMode: boolean;
    allowOfflineModePlayers: boolean;
    enforceSecureProfileDisabled: boolean;
    connectionThrottleDisabled: boolean;
    hasToken: boolean;
    configSynced: boolean;
}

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
    hasToken: boolean;
    allowOfflineModePlayers: boolean;
    platform: string;
    configYaml?: string | null;
    authPluginsDetected?: string[];
    diagnostics: MinekubeDiagnostics;
}

const detectedEndpoints = new Map<string, string>();
const cfTunnelProcs = new Map<string, ChildProcess>();
const boreProcs = new Map<string, ChildProcess>();
const boreEndpoints = new Map<string, string>();
let boreDownloadPromise: Promise<string> | null = null;

/**
 * Ensures `enforce-secure-profile=false` in server.properties (required by minekube/connect-java
 * even in online mode) and sets `online-mode` when explicitly provided.
 */
export function writeServerPropertiesMode(serverDir: string, onlineMode?: boolean, forceDisableSecureProfile = true): void {
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '# Minecraft server properties\n';
        if (onlineMode !== undefined) {
            if (/^online-mode=/m.test(raw)) {
                raw = raw.replace(/^online-mode=.*$/m, `online-mode=${onlineMode ? 'true' : 'false'}`);
            } else {
                raw = `${raw.trimEnd()}\nonline-mode=${onlineMode ? 'true' : 'false'}\n`;
            }
        }
        if (forceDisableSecureProfile || onlineMode === false) {
            if (/^enforce-secure-profile=/m.test(raw)) {
                raw = raw.replace(/^enforce-secure-profile=.*$/m, 'enforce-secure-profile=false');
            } else {
                raw = `${raw.trimEnd()}\nenforce-secure-profile=false\n`;
            }
        }
        fs.writeFileSync(propsPath, raw);
    } catch {
        // ignore if server directory not initialized yet
    }
}

export function readServerOnlineMode(serverDir: string): boolean {
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        if (!fs.existsSync(propsPath)) return true;
        const raw = fs.readFileSync(propsPath, 'utf8');
        const m = raw.match(/^online-mode\s*=\s*(true|false)/im);
        return m ? m[1].toLowerCase() === 'true' : true;
    } catch {
        return true;
    }
}

function readEnforceSecureProfileDisabled(serverDir: string): boolean {
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        if (!fs.existsSync(propsPath)) return false;
        const raw = fs.readFileSync(propsPath, 'utf8');
        return /^enforce-secure-profile\s*=\s*false/im.test(raw);
    } catch {
        return false;
    }
}

/**
 * Official minekube/connect-java docs require `settings.connection-throttle: -1` in bukkit.yml
 * so Connect handshake retries from proxy edge are never throttled.
 */
export function ensureBukkitConnectionThrottle(serverDir: string): void {
    const bukkitPath = path.join(serverDir, 'bukkit.yml');
    try {
        if (!fs.existsSync(bukkitPath)) {
            fs.writeFileSync(bukkitPath, 'settings:\n  connection-throttle: -1\n');
            return;
        }
        let raw = fs.readFileSync(bukkitPath, 'utf8');
        if (/^\s*connection-throttle\s*:/m.test(raw)) {
            raw = raw.replace(/^(\s*connection-throttle\s*:\s*).*$/m, '$1-1');
        } else if (/^settings\s*:/m.test(raw)) {
            raw = raw.replace(/^settings\s*:\s*$/m, 'settings:\n  connection-throttle: -1');
        } else {
            raw = `${raw.trimEnd()}\nsettings:\n  connection-throttle: -1\n`;
        }
        fs.writeFileSync(bukkitPath, raw);
    } catch {
        // ignore
    }
}

function readBukkitThrottleDisabled(serverDir: string): boolean {
    const bukkitPath = path.join(serverDir, 'bukkit.yml');
    try {
        if (!fs.existsSync(bukkitPath)) return false;
        const raw = fs.readFileSync(bukkitPath, 'utf8');
        return /^\s*connection-throttle\s*:\s*-1\s*$/m.test(raw);
    } catch {
        return false;
    }
}

function readConnectAllowOffline(serverDir: string): boolean {
    const cfgPath = path.join(serverDir, 'plugins', 'connect', 'config.yml');
    try {
        if (!fs.existsSync(cfgPath)) return false;
        const raw = fs.readFileSync(cfgPath, 'utf8');
        const m = raw.match(/^\s*allow-offline-mode-players\s*:\s*(true|false)/im);
        return m ? m[1].toLowerCase() === 'true' : false;
    } catch {
        return false;
    }
}

/**
 * Synchronizes `server.properties`, `bukkit.yml`, `plugins/connect/config.yml`, and optional
 * `plugins/Gate/config.yml` for Online (Premium) vs Offline (Cracked) mode.
 *
 * CRITICAL FIX: Minekube Connect Java plugin (`connect-spigot.jar` / `connect-velocity.jar` / `connect-bungee.jar`)
 * uses TOP-LEVEL kebab-case `allow-offline-mode-players: true` in `plugins/connect/config.yml`
 * (NOT Gate proxy's nested `connect.allowOfflineModePlayers`).
 */
export function syncMinekubeOfflineMode(
    serverDir: string,
    onlineMode: boolean,
    customEndpoint?: string
): MinekubeDiagnostics {
    const allowOffline = !onlineMode;
    const hasConnect = Boolean(findMinekubeJar(serverDir)) || fs.existsSync(path.join(serverDir, 'plugins', 'connect'));

    // 1. Update server.properties (keep enforce-secure-profile=false whenever Minekube Connect is installed!)
    writeServerPropertiesMode(serverDir, onlineMode, hasConnect || allowOffline);

    // 2. Ensure bukkit.yml connection-throttle: -1 when Minekube Connect is installed or Paper/Spigot files exist
    if (hasConnect || fs.existsSync(path.join(serverDir, 'bukkit.yml'))) {
        ensureBukkitConnectionThrottle(serverDir);
    }

    // 3. Create/update plugins/connect/config.yml with official top-level kebab-case keys
    const cleanEndpoint = customEndpoint
        ? customEndpoint
              .toLowerCase()
              .replace(/\.play\.minekube\.net$/i, '')
              .replace(/[^a-z0-9-]/g, '')
              .slice(0, 32)
        : '';

    if (hasConnect || cleanEndpoint) {
        const cfgDir = path.join(serverDir, 'plugins', 'connect');
        fs.mkdirSync(cfgDir, { recursive: true });
        const cfgPath = path.join(cfgDir, 'config.yml');
        let raw = fs.existsSync(cfgPath)
            ? fs.readFileSync(cfgPath, 'utf8')
            : '# Minekube Connect configuration (managed by Astro Cloud v4.0)\n';

        // Strip legacy broken Gate-style nested block written by older Astro Cloud versions
        raw = raw.replace(/\n?^connect:\s*\n\s+allowOfflineModePlayers:\s*(?:true|false)\s*\n?/gm, '\n');
        raw = raw.replace(/^\s*allowOfflineModePlayers:\s*(?:true|false)\s*\n?/gm, '');

        // Set official top-level `allow-offline-mode-players`
        if (/^allow-offline-mode-players\s*:/m.test(raw)) {
            raw = raw.replace(/^allow-offline-mode-players\s*:.*$/m, `allow-offline-mode-players: ${allowOffline}`);
        } else if (/^\s+allow-offline-mode-players\s*:/m.test(raw)) {
            raw = raw.replace(/^\s+allow-offline-mode-players\s*:.*$/m, `allow-offline-mode-players: ${allowOffline}`);
        } else {
            raw = `${raw.trimEnd()}\nallow-offline-mode-players: ${allowOffline}\n`;
        }

        if (cleanEndpoint) {
            if (/^\s*endpoint\s*:/m.test(raw)) {
                raw = raw.replace(/^\s*endpoint\s*:.*$/m, `endpoint: ${cleanEndpoint}`);
            } else {
                raw = `${raw.trimEnd()}\nendpoint: ${cleanEndpoint}\n`;
            }
        }

        // Collapse excessive blank lines
        raw = raw.replace(/\n{3,}/g, '\n\n').trim() + '\n';
        fs.writeFileSync(cfgPath, raw);
    }

    // 4. Also update Velocity / Bungee / Gate proxy configs if present
    const gateCfg = path.join(serverDir, 'plugins', 'Gate', 'config.yml');
    if (fs.existsSync(gateCfg)) {
        try {
            let gRaw = fs.readFileSync(gateCfg, 'utf8');
            if (/allowOfflineModePlayers\s*:/i.test(gRaw)) {
                gRaw = gRaw.replace(/allowOfflineModePlayers\s*:\s*(true|false)/gi, `allowOfflineModePlayers: ${allowOffline}`);
                fs.writeFileSync(gateCfg, gRaw);
            }
        } catch {
            // ignore
        }
    }

    const velocityToml = path.join(serverDir, 'velocity.toml');
    if (fs.existsSync(velocityToml)) {
        try {
            let vRaw = fs.readFileSync(velocityToml, 'utf8');
            if (/^online-mode\s*=/m.test(vRaw)) {
                vRaw = vRaw.replace(/^online-mode\s*=\s*(true|false)/m, `online-mode = ${onlineMode}`);
            }
            if (/^force-key-authentication\s*=/m.test(vRaw)) {
                vRaw = vRaw.replace(/^force-key-authentication\s*=\s*(true|false)/m, 'force-key-authentication = false');
            }
            fs.writeFileSync(velocityToml, vRaw);
        } catch {
            // ignore
        }
    }

    // BungeeCord / Waterfall root config.yml (only touch if Bungee-specific keys exist)
    const bungeeCfg = path.join(serverDir, 'config.yml');
    if (fs.existsSync(bungeeCfg)) {
        try {
            let bRaw = fs.readFileSync(bungeeCfg, 'utf8');
            if (/^online_mode\s*:/m.test(bRaw) && /^listeners\s*:/m.test(bRaw)) {
                bRaw = bRaw.replace(/^online_mode\s*:\s*(true|false)/m, `online_mode: ${onlineMode}`);
                if (/^enforce_secure_profile\s*:/m.test(bRaw)) {
                    bRaw = bRaw.replace(/^enforce_secure_profile\s*:\s*(true|false)/m, 'enforce_secure_profile: false');
                }
                fs.writeFileSync(bungeeCfg, bRaw);
            }
        } catch {
            // ignore
        }
    }

    return getMinekubeDiagnostics(serverDir);
}

/**
 * Saves a user's Minekube Connect endpoint token to `plugins/connect/token.json`
 * (official minekube/connect-java token file — supports raw token string, `CONNECT_TOKEN=...`,
 * or JSON payload downloaded from https://app.minekube.com).
 */
export function saveMinekubeToken(serverDir: string, rawTokenInput: string): { hasToken: boolean } {
    const cfgDir = path.join(serverDir, 'plugins', 'connect');
    const tokenPath = path.join(cfgDir, 'token.json');
    let trimmed = String(rawTokenInput || '').trim();
    if (!trimmed) {
        if (fs.existsSync(tokenPath)) fs.rmSync(tokenPath, { force: true });
        return { hasToken: false };
    }
    // Support pasting `CONNECT_TOKEN=T-xxxx` or `export CONNECT_TOKEN="T-xxxx"`
    const envMatch = trimmed.match(/^(?:export\s+)?CONNECT_TOKEN\s*=\s*(.+)$/i);
    if (envMatch) {
        trimmed = envMatch[1].trim();
    }
    fs.mkdirSync(cfgDir, { recursive: true });
    let payload: string;
    if (trimmed.startsWith('{')) {
        // Validate valid JSON if user pasted the full token.json downloaded from Minekube Dashboard
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object') {
            throw new Error('Invalid token.json content.');
        }
        if (typeof (parsed as any).token === 'string') {
            (parsed as any).token = (parsed as any).token.trim().replace(/[\r\n]/g, '');
        }
        payload = JSON.stringify(parsed);
    } else {
        // Strip accidental quotes/newlines/spaces; Minekube expects exact token without trailing newline
        const clean = trimmed.replace(/^["']|["']$/g, '').replace(/[\r\n\s]/g, '');
        if (clean.length < 8) {
            throw new Error('Minekube Connect token looks too short.');
        }
        payload = JSON.stringify({ token: clean });
    }
    // No trailing newline per official Minekube Connect docs
    fs.writeFileSync(tokenPath, payload, { mode: 0o600 });
    return { hasToken: true };
}

export function hasMinekubeToken(serverDir: string): boolean {
    const tokenPath = path.join(serverDir, 'plugins', 'connect', 'token.json');
    try {
        return fs.existsSync(tokenPath) && fs.statSync(tokenPath).size > 4;
    } catch {
        return false;
    }
}

export function getMinekubeDiagnostics(serverDir: string): MinekubeDiagnostics {
    const onlineMode = readServerOnlineMode(serverDir);
    const allowOfflineModePlayers = readConnectAllowOffline(serverDir);
    const enforceSecureProfileDisabled = readEnforceSecureProfileDisabled(serverDir);
    const connectionThrottleDisabled = readBukkitThrottleDisabled(serverDir);
    const hasToken = hasMinekubeToken(serverDir);
    const configSynced =
        enforceSecureProfileDisabled &&
        connectionThrottleDisabled &&
        allowOfflineModePlayers === !onlineMode;
    return {
        onlineMode,
        allowOfflineModePlayers,
        enforceSecureProfileDisabled,
        connectionThrottleDisabled,
        hasToken,
        configSynced,
    };
}

export function ingestMinekubeLogLine(serverUuid: string, rawLine: string, skipDbUpdate = false): string | null {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (!line) return null;

    const match = line.match(/([a-z0-9][a-z0-9-]*\.play\.minekube\.net)/i);
    if (match) {
        const endpoint = match[1].toLowerCase();
        if (detectedEndpoints.get(serverUuid) !== endpoint) {
            detectedEndpoints.set(serverUuid, endpoint);
            if (!skipDbUpdate) {
                void db
                    .execute('UPDATE servers SET minekub_enabled = 1, minekub_endpoint = ? WHERE uuid = ?', [
                        endpoint,
                        serverUuid,
                    ])
                    .catch(() => {});
            }
        }
        return endpoint;
    }
    return null;
}

const MINEKUBE_JAR_RE =
    /^(?:connect(?:-(?:spigot|paper|velocity|bungee|bukkit|java|waterfall))?|minekube-connect)(?:[-_v.]\d[\w.-]*)?\.jar$/i;

export function findMinekubeJar(serverDir: string): string | null {
    const pluginsDir = path.join(serverDir, 'plugins');
    if (!fs.existsSync(pluginsDir)) return null;
    try {
        const files = fs.readdirSync(pluginsDir);
        const match = files.find((f) => MINEKUBE_JAR_RE.test(f));
        return match || null;
    } catch {
        return null;
    }
}

function detectAuthLoginPlugins(serverDir: string): string[] {
    const pluginsDir = path.join(serverDir, 'plugins');
    if (!fs.existsSync(pluginsDir)) return [];
    try {
        return fs
            .readdirSync(pluginsDir)
            .filter((f) => /\.jar$/i.test(f) && /(fastlogin|loginto|librelogin|nlogin|authme|jpremium|nexauth|openlogin)/i.test(f));
    } catch {
        return [];
    }
}

function readSafeConfigYaml(serverDir: string): string | null {
    const cfgPath = path.join(serverDir, 'plugins', 'connect', 'config.yml');
    if (!fs.existsSync(cfgPath)) return null;
    try {
        return fs.readFileSync(cfgPath, 'utf8').slice(0, 4000);
    } catch {
        return null;
    }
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
    const diagnostics = getMinekubeDiagnostics(serverDir);
    const liveEndpoint =
        detectedEndpoints.get(serverUuid) ||
        dbEndpoint ||
        (customName ? `${customName}.play.minekube.net` : null);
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
        hasToken: diagnostics.hasToken,
        allowOfflineModePlayers: diagnostics.allowOfflineModePlayers,
        platform: softwareType,
        configYaml: readSafeConfigYaml(serverDir),
        authPluginsDetected: detectAuthLoginPlugins(serverDir),
        diagnostics,
    };
}

export async function ensureMinekubeAutoInstalled(
    serverUuid: string,
    serverDir: string,
    softwareType = 'paper',
    onLog?: (line: string) => void,
    skipDbUpdate = false
): Promise<void> {
    const sw = softwareType.toLowerCase();
    if (!['paper', 'purpur', 'folia', 'spigot', 'velocity', 'bungeecord'].includes(sw)) {
        return;
    }
    if (findMinekubeJar(serverDir)) {
        // Auto-repair legacy camelCase YAML & enforce-secure-profile + connection-throttle on every boot!
        const onlineMode = readServerOnlineMode(serverDir);
        syncMinekubeOfflineMode(serverDir, onlineMode);
        return;
    }
    try {
        onLog?.('[Connect] Auto-installing Minekube Connect for instant public IP...');
        const res = await installMinekubeConnect(serverUuid, serverDir, sw, undefined, { skipDbUpdate });
        onLog?.(`[Connect] Minekube Connect ready (${res.jarFile}). Public IP will appear in console shortly!`);
    } catch (err) {
        onLog?.(`[Connect] Minekube auto-install skipped: ${(err as Error).message}`);
    }
}

export async function saveCustomDomain(serverUuid: string, customDomain: string): Promise<void> {
    const clean = customDomain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').slice(0, 190);
    await db.execute('UPDATE servers SET custom_domain = ? WHERE uuid = ?', [clean || null, serverUuid]);
}

function spawnCloudflared(serverUuid: string, plainToken: string): void {
    const existing = cfTunnelProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        cfTunnelProcs.delete(serverUuid);
    }
    const cfBin = fs.existsSync(path.resolve(process.cwd(), 'runtime/bin/cloudflared'))
        ? path.resolve(process.cwd(), 'runtime/bin/cloudflared')
        : 'cloudflared';
    // Pass token via TUNNEL_TOKEN env var so it is NOT exposed in `ps aux` / `/proc/<pid>/cmdline`!
    const child = spawn(cfBin, ['tunnel', '--no-autoupdate', 'run'], {
        stdio: 'ignore',
        detached: false,
        env: {
            PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
            HOME: process.env.HOME || '/tmp',
            TUNNEL_TOKEN: plainToken,
        },
    });
    child.on('error', () => {
        cfTunnelProcs.delete(serverUuid);
    });
    child.on('exit', () => {
        cfTunnelProcs.delete(serverUuid);
    });
    cfTunnelProcs.set(serverUuid, child);
}

export async function startServerCfTunnel(
    serverUuid: string,
    token: string,
    hostname: string,
    skipDbUpdate = false
): Promise<{ active: boolean; hostname: string }> {
    const cleanToken = token.trim();
    const cleanHost = hostname.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').slice(0, 190);

    if (!skipDbUpdate) {
        await db.execute('UPDATE servers SET cf_tunnel_token = ?, cf_tunnel_hostname = ? WHERE uuid = ?', [
            cleanToken ? encryptSecret(cleanToken) : null,
            cleanHost || null,
            serverUuid,
        ]);
    }
    if (!cleanToken) {
        const existing = cfTunnelProcs.get(serverUuid);
        if (existing) {
            try { existing.kill('SIGTERM'); } catch {}
            cfTunnelProcs.delete(serverUuid);
        }
        return { active: false, hostname: cleanHost };
    }
    spawnCloudflared(serverUuid, cleanToken);
    return { active: cfTunnelProcs.has(serverUuid), hostname: cleanHost };
}

export async function bootSavedCfTunnel(serverUuid: string): Promise<void> {
    if (cfTunnelProcs.has(serverUuid)) return;
    try {
        const row = await db.queryOne<{ cf_tunnel_token: string | null }>(
            'SELECT cf_tunnel_token FROM servers WHERE uuid = ?',
            [serverUuid]
        );
        const token = decryptSecret(row?.cf_tunnel_token);
        if (token) spawnCloudflared(serverUuid, token);
    } catch {
        // ignore
    }
}

export async function stopServerCfTunnel(serverUuid: string, skipDbUpdate = false): Promise<void> {
    const existing = cfTunnelProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        cfTunnelProcs.delete(serverUuid);
    }
    if (!skipDbUpdate) {
        await db.execute('UPDATE servers SET cf_tunnel_token = NULL WHERE uuid = ?', [serverUuid]);
    }
}

/**
 * Non-blocking async download & extraction of `bore` v0.6.0 (replaces blocking execSync).
 */
async function ensureBoreBinary(): Promise<string> {
    if (process.platform === 'win32') return 'bore';
    const binDir = path.resolve(process.cwd(), 'runtime/bin');
    const borePath = path.join(binDir, 'bore');
    if (fs.existsSync(borePath)) return borePath;

    if (boreDownloadPromise) return boreDownloadPromise;

    boreDownloadPromise = (async () => {
        fs.mkdirSync(binDir, { recursive: true });
        const arch = process.arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl';
        const url = `https://github.com/ekzhang/bore/releases/download/v0.6.0/bore-v0.6.0-${arch}.tar.gz`;
        const tgz = path.join(binDir, `bore-${Date.now()}.tar.gz`);
        try {
            const { buffer } = await safeFetchBuffer(url, { maxBytes: 25 * 1024 * 1024, timeoutMs: 45_000 });
            if (buffer.length < 100_000) {
                throw new Error('Downloaded bore archive appears truncated.');
            }
            await fs.promises.writeFile(tgz, buffer);
            await tar.x({
                file: tgz,
                cwd: binDir,
                filter: (entryPath) => path.basename(entryPath) === 'bore' && !entryPath.includes('..'),
            });
            if (!fs.existsSync(borePath)) {
                throw new Error('bore binary not found after archive extraction.');
            }
            await fs.promises.chmod(borePath, 0o755);
            return borePath;
        } finally {
            await fs.promises.rm(tgz, { force: true }).catch(() => {});
        }
    })().finally(() => {
        boreDownloadPromise = null;
    });

    return boreDownloadPromise;
}

export async function startCrackedBoreTunnel(
    serverUuid: string,
    port: number
): Promise<{ active: boolean; endpoint: string | null }> {
    if (!isValidServerPort(port)) {
        throw new Error('Invalid server port for bore tunnel (must be 1024-65535).');
    }
    const existing = boreProcs.get(serverUuid);
    if (existing) {
        try { existing.kill('SIGTERM'); } catch {}
        boreProcs.delete(serverUuid);
    }
    const boreBin = await ensureBoreBinary();
    const child = spawn(boreBin, ['local', String(port), '--to', 'bore.pub'], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    boreProcs.set(serverUuid, child);

    const detected = await new Promise<string | null>((resolve) => {
        let done = false;
        const finish = (val: string | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(val);
        };
        const timer = setTimeout(() => finish(boreEndpoints.get(serverUuid) || null), 9000);
        const onData = (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            const m = text.match(/bore\.pub:(\d+)/i);
            if (m) {
                const ep = `bore.pub:${m[1]}`;
                boreEndpoints.set(serverUuid, ep);
                finish(ep);
            }
        };
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.on('error', () => {
            boreProcs.delete(serverUuid);
            boreEndpoints.delete(serverUuid);
            finish(null);
        });
        child.on('exit', () => {
            boreProcs.delete(serverUuid);
            boreEndpoints.delete(serverUuid);
            finish(null);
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

export function stopAllTunnels(): void {
    for (const [, p] of cfTunnelProcs) {
        try { p.kill('SIGTERM'); } catch {}
    }
    cfTunnelProcs.clear();
    for (const [, p] of boreProcs) {
        try { p.kill('SIGTERM'); } catch {}
    }
    boreProcs.clear();
    boreEndpoints.clear();
}

export async function installMinekubeConnect(
    serverUuid: string,
    serverDir: string,
    softwareType = 'paper',
    customEndpoint?: string,
    opts?: { skipDbUpdate?: boolean; token?: string; onlineMode?: boolean }
): Promise<{ jarFile: string; endpointHint: string | null; hasToken: boolean; diagnostics: MinekubeDiagnostics }> {
    const pluginsDir = path.join(serverDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });

    const sw = softwareType.toLowerCase();
    const ghAsset =
        sw === 'velocity'
            ? 'connect-velocity.jar'
            : sw === 'bungeecord' || sw === 'waterfall'
              ? 'connect-bungee.jar'
              : 'connect-spigot.jar';

    let buffer: Buffer | null = null;
    let destName = ghAsset;

    // 1. Prefer official latest GitHub release from minekube/connect-java (always newest e.g. v0.15.18+, full MC 1.13–26.3 support)
    try {
        const ghUrl = `https://github.com/minekube/connect-java/releases/latest/download/${ghAsset}`;
        const dl = await safeFetchBuffer(ghUrl, {
            maxBytes: 60 * 1024 * 1024,
            timeoutMs: 45_000,
            headers: { 'User-Agent': USER_AGENT },
        });
        if (dl.buffer.length > 50_000) {
            buffer = dl.buffer;
            destName = ghAsset;
        }
    } catch {
        buffer = null;
    }

    // 2. Automatic Modrinth API fallback if GitHub is unreachable or rate-limited
    if (!buffer) {
        const res = await fetch(`https://api.modrinth.com/v2/project/${MINEKUBE_MODRINTH_PROJECT}/version`, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch Minekube Connect from GitHub & Modrinth (HTTP ${res.status})`);
        }
        const versions = (await res.json()) as Array<{
            loaders?: string[];
            files?: Array<{ url: string; filename: string; primary?: boolean }>;
        }>;

        const targetLoader = sw === 'velocity' ? 'velocity' : sw === 'bungeecord' ? 'bungeecord' : 'paper';

        const matchedVer =
            versions.find((v) => v.loaders?.some((l) => l.toLowerCase() === targetLoader)) ||
            versions.find((v) =>
                v.loaders?.some((l) => ['paper', 'spigot', 'purpur', 'folia', 'bukkit'].includes(l.toLowerCase()))
            ) ||
            versions[0];

        const fileObj = matchedVer?.files?.find((f) => f.primary) || matchedVer?.files?.[0];
        if (!fileObj?.url) {
            throw new Error('Could not find a downloadable Minekube Connect jar from GitHub or Modrinth.');
        }

        const dl = await safeFetchBuffer(fileObj.url, {
            maxBytes: 60 * 1024 * 1024,
            timeoutMs: 60_000,
            headers: { 'User-Agent': USER_AGENT },
        });
        buffer = dl.buffer;
        destName = path.basename(fileObj.filename || ghAsset).replace(/[^a-zA-Z0-9._-]/g, '_');
    }

    // Replace any older official Minekube connect jar to avoid duplicate plugin loading errors
    const prevJar = findMinekubeJar(serverDir);
    if (prevJar && prevJar !== destName) {
        fs.rmSync(path.join(pluginsDir, prevJar), { force: true });
    }
    await fs.promises.writeFile(path.join(pluginsDir, destName), buffer);

    const cleanName = String(customEndpoint || '')
        .toLowerCase()
        .replace(/\.play\.minekube\.net$/i, '')
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 32);

    const effectiveOnlineMode = opts?.onlineMode !== undefined ? opts.onlineMode : readServerOnlineMode(serverDir);
    const diagnostics = syncMinekubeOfflineMode(serverDir, effectiveOnlineMode, cleanName || undefined);

    if (opts?.token !== undefined && opts.token.trim().length > 0) {
        saveMinekubeToken(serverDir, opts.token);
    }

    let endpointHint: string | null = null;
    if (cleanName) {
        endpointHint = `${cleanName}.play.minekube.net`;
        detectedEndpoints.set(serverUuid, endpointHint);
    }

    if (!opts?.skipDbUpdate) {
        await db.execute(
            'UPDATE servers SET minekub_enabled = 1, minekub_endpoint = COALESCE(?, minekub_endpoint) WHERE uuid = ?',
            [endpointHint, serverUuid]
        );
    }

    const updatedDiag = getMinekubeDiagnostics(serverDir);
    return { jarFile: destName, endpointHint, hasToken: updatedDiag.hasToken, diagnostics: updatedDiag };
}

export async function removeMinekubeConnect(
    serverUuid: string,
    serverDir: string,
    opts?: { skipDbUpdate?: boolean }
): Promise<void> {
    const jar = findMinekubeJar(serverDir);
    if (jar) {
        fs.rmSync(path.join(serverDir, 'plugins', jar), { force: true });
    }
    detectedEndpoints.delete(serverUuid);
    if (!opts?.skipDbUpdate) {
        await db.execute('UPDATE servers SET minekub_enabled = 0, minekub_endpoint = NULL WHERE uuid = ?', [serverUuid]);
    }
}
