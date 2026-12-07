/**
 * Astro Cloud v4.2 — Remote Node Agent (`astro-node`)
 * Run on any secondary Linux VPS (Node 22+, zero Docker, zero systemd needed).
 *
 * Features:
 * - Outbound Reverse WebSocket Tunnel to Panel (works seamlessly behind NAT / CGNAT / firewalls / Cloudflare!)
 * - Built-in raw TCP stream forwarding (`tcp_*`) for Panel Multi-Domain Minecraft Subdomain Routing
 * - Real Linux /proc telemetry: CPU %, RAM (VmRSS), cached async Disk usage, Uptime, PID
 * - Full File Manager parity: list, read, write, mkdir, rename, copy, chmod, delete, compress, decompress, pull, upload, download
 * - Full Backup Manager parity: create, list, restore, delete, download (SHA-1 verified)
 * - Crash-recovery auto-restart (`on-failure`), `.astro.pid` orphan detection & clean Stop/Restart
 * - Symlink-safe path sandboxing (`resolveServerPath`), SSRF-safe downloads, zip-bomb limits, timing-safe auth
 */
import './backend/src/utils/installAsyncPatch';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import * as tar from 'tar';
import { WebSocket, WebSocketServer } from 'ws';
import { formatModeString, normalizePosixPath, resolveServerPath } from './backend/src/files/pathSafety';
import { ensureJavaRuntime } from './backend/src/minecraft/java';
import {
    ensureServerDirLinked,
    getLiveServerNetworkHints,
    getMinekubeStatus,
    getStandardServerScanRoots,
    ingestMinekubeLogLine,
    installMinekubeConnect,
    isValidDiskServerFolderName,
    readServerOnlineMode,
    removeMinekubeConnect,
    sanitizeExtraScanRoot,
    saveMinekubeToken,
    scanRootsForDiskServers,
    startCrackedBoreTunnel,
    startServerCfTunnel,
    stopAllTunnels,
    stopCrackedBoreTunnel,
    stopServerCfTunnel,
    syncMinekubeOfflineMode,
} from './backend/src/minecraft/minekub';
import { installModrinthProject } from './backend/src/minecraft/modrinth';
import { playerManager } from './backend/src/minecraft/playerManager';
import { installMinecraftServer, SupportedSoftware } from './backend/src/minecraft/software';
import { safeEqual } from './backend/src/utils/crypto';
import { isValidServerPort, safeFetchBuffer, sanitizeJarFilename } from './backend/src/utils/networkSafety';
import { detectHostMemoryLimitMb, protectHostFromChildProcess, tuneLowCpuPaperSpark } from './backend/src/utils/startup';

// Load dedicated .env.node first (with legacy .astro-node.env fallback) so PM2 restarts & VPS reboots ALWAYS keep remote node tokens!
const NODE_ENV_FILE = path.resolve(process.cwd(), '.env.node');
const LEGACY_NODE_ENV_FILE = path.resolve(process.cwd(), '.astro-node.env');
if (fs.existsSync(NODE_ENV_FILE)) {
    dotenv.config({ path: NODE_ENV_FILE });
} else if (fs.existsSync(LEGACY_NODE_ENV_FILE)) {
    dotenv.config({ path: LEGACY_NODE_ENV_FILE });
}
dotenv.config();

const AGENT_VERSION = '4.4.0-astro-node';
const PANEL_URL = (process.env.PANEL_URL || '').replace(/\/+$/, '');
const NODE_TOKEN_ID = process.env.NODE_TOKEN_ID || '';
const NODE_TOKEN = process.env.NODE_TOKEN || '';
const NODE_PORT = Number(process.env.NODE_PORT || 8080);
const NODE_HOST = process.env.NODE_HOST || '0.0.0.0';
const DETACH_ON_SHUTDOWN = process.env.DETACH_SERVERS_ON_SHUTDOWN === 'true';
const SELF_HEAL_SERVERS = String(process.env.NODE_SELF_HEAL_SERVERS ?? 'true').toLowerCase() !== 'false';
const SELF_HEAL_DELAY_SEC = Math.max(1, Math.min(60, Math.floor(Number(process.env.NODE_SELF_HEAL_DELAY_SEC || 6))));
const NODE_STATE_FILE = path.resolve(process.cwd(), 'storage', 'node-state.json');

const SERVERS_DIR = path.resolve(process.cwd(), process.env.NODE_SERVERS_DIR || 'storage/node-servers');
const BACKUPS_DIR = path.resolve(process.cwd(), process.env.NODE_BACKUPS_DIR || 'storage/node-backups');
const LOGS_DIR = path.resolve(process.cwd(), process.env.NODE_LOGS_DIR || 'storage/node-logs');
fs.mkdirSync(SERVERS_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

if (!NODE_TOKEN_ID || !NODE_TOKEN) {
    console.error('[astro-node] ERROR: NODE_TOKEN_ID and NODE_TOKEN env vars are required!');
    console.error('Example: save credentials in .env.node and run: pm2 start ecosystem.config.cjs --only astro-node --update-env');
    process.exit(1);
}

const EXPECTED_AUTH = `${NODE_TOKEN_ID}.${NODE_TOKEN}`;
const MAX_DECOMPRESS_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_DECOMPRESS_ENTRIES = 50_000;
const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
const CLK_TCK = 100; // Standard Linux USER_HZ

type ServerState = 'offline' | 'starting' | 'running' | 'stopping';

interface CpuSample {
    procTicks: number;
    timeMs: number;
}

interface ManagedServer {
    uuid: string;
    proc: ChildProcess | null;
    state: ServerState;
    startedAt: number;
    logs: string[];
    subscribers: Set<(ev: string, data?: string) => void>;
    manualStop: boolean;
    crashTimestamps: number[];
    lastMeta?: Record<string, any>;
    cpuSample?: CpuSample;
    lastCpuPct: number;
    pendingLogLines: string[];
    logFlushTimer?: NodeJS.Timeout;
    startFallbackTimer?: NodeJS.Timeout;
    restartTimer?: NodeJS.Timeout;
    onlinePlayers: Set<string>;
}

const servers = new Map<string, ManagedServer>();
const startingLocks = new Set<string>();
const diskCache = new Map<string, { bytes: number; at: number; pending?: boolean }>();

function sanitizeUuid(uuid: string): string {
    const clean = String(uuid || '').trim();
    if (!isValidDiskServerFolderName(clean)) {
        throw new Error('Invalid server UUID.');
    }
    return clean;
}

interface NodeDesiredServer {
    meta: Record<string, any>;
    updatedAt: string;
}

function readNodeDesiredState(): Record<string, NodeDesiredServer> {
    try {
        if (!fs.existsSync(NODE_STATE_FILE)) return {};
        const parsed = JSON.parse(fs.readFileSync(NODE_STATE_FILE, 'utf8'));
        if (parsed && typeof parsed.running === 'object' && parsed.running !== null) {
            return parsed.running as Record<string, NodeDesiredServer>;
        }
    } catch {
        // Ignore corrupted state file
    }
    return {};
}

function writeNodeDesiredState(running: Record<string, NodeDesiredServer>): void {
    try {
        fs.mkdirSync(path.dirname(NODE_STATE_FILE), { recursive: true });
        const tmp = `${NODE_STATE_FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), running }, null, 2), {
            mode: 0o600,
        });
        fs.renameSync(tmp, NODE_STATE_FILE);
    } catch (err) {
        console.warn('[astro-node] Failed to persist node-state.json:', (err as Error).message);
    }
}

function saveDesiredRunningServer(uuid: string, meta?: Record<string, any>): void {
    const state = readNodeDesiredState();
    state[uuid] = {
        meta: meta && typeof meta === 'object' ? { ...meta } : state[uuid]?.meta || {},
        updatedAt: new Date().toISOString(),
    };
    writeNodeDesiredState(state);
}

function clearDesiredRunningServer(uuid: string): void {
    const state = readNodeDesiredState();
    if (uuid in state) {
        delete state[uuid];
        writeNodeDesiredState(state);
    }
}

function getServerDir(uuid: string): string {
    const safe = sanitizeUuid(uuid);
    const dir = path.join(SERVERS_DIR, safe);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function getBackupDir(uuid: string): string {
    const safe = sanitizeUuid(uuid);
    const dir = path.join(BACKUPS_DIR, safe);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function getPidFilePath(uuid: string): string {
    return path.join(getServerDir(uuid), '.astro.pid');
}

function getLogFilePath(uuid: string): string {
    return path.join(LOGS_DIR, `${sanitizeUuid(uuid)}.log`);
}

function isProcessAliveAndMine(pid: number, uuid: string): boolean {
    if (!Number.isInteger(pid) || pid <= 1) return false;
    try {
        process.kill(pid, 0);
    } catch {
        return false;
    }
    // Verify via /proc/<pid>/cmdline or cwd on Linux to prevent PID reuse false positives
    if (process.platform === 'linux') {
        try {
            const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
            if (cwd.includes(uuid)) return true;
        } catch {
            // fallback to cmdline
        }
        try {
            const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
            return /java|minecraft|paper|purpur|fabric|forge|velocity|bungee/i.test(cmdline);
        } catch {
            return false;
        }
    }
    return true;
}

function detectOrphanPid(uuid: string): number | null {
    const pidFile = getPidFilePath(uuid);
    try {
        if (!fs.existsSync(pidFile)) return null;
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        if (isProcessAliveAndMine(pid, uuid)) return pid;
        fs.rmSync(pidFile, { force: true });
        return null;
    } catch {
        return null;
    }
}

function readTailLines(filePath: string, maxBytes = 64 * 1024, maxLines = 300): string[] {
    try {
        if (!fs.existsSync(filePath)) return [];
        const stat = fs.statSync(filePath);
        if (stat.size === 0) return [];
        const start = Math.max(0, stat.size - maxBytes);
        const len = stat.size - start;
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        fs.closeSync(fd);
        const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
        return lines.slice(-maxLines);
    } catch {
        return [];
    }
}

function getManaged(uuid: string): ManagedServer {
    const safe = sanitizeUuid(uuid);
    let m = servers.get(safe);
    if (!m) {
        const orphanPid = detectOrphanPid(safe);
        m = {
            uuid: safe,
            proc: null,
            state: orphanPid ? 'running' : 'offline',
            startedAt: orphanPid ? Date.now() : 0,
            logs: readTailLines(getLogFilePath(safe)),
            subscribers: new Set(),
            manualStop: false,
            crashTimestamps: [],
            lastCpuPct: 0,
            pendingLogLines: [],
            onlinePlayers: new Set(),
        };
        servers.set(safe, m);
    } else if (!m.proc && m.state === 'offline') {
        const orphanPid = detectOrphanPid(safe);
        if (orphanPid) {
            m.state = 'running';
            if (!m.startedAt) m.startedAt = Date.now();
        }
    }
    return m;
}

function flushLogBatch(m: ManagedServer): void {
    if (m.pendingLogLines.length === 0) return;
    const chunk = m.pendingLogLines.splice(0, m.pendingLogLines.length).join('\n') + '\n';
    const logPath = getLogFilePath(m.uuid);
    void (async () => {
        try {
            const st = await fs.promises.stat(logPath).catch(() => null);
            if (st && st.size > MAX_LOG_FILE_BYTES) {
                await fs.promises.rename(logPath, `${logPath}.old`).catch(() => {});
            }
            await fs.promises.appendFile(logPath, chunk);
        } catch {
            // ignore disk log errors
        }
    })();
}

function emitEvent(uuid: string, ev: string, data?: string): void {
    const m = getManaged(uuid);
    if (ev === 'console output' && data !== undefined) {
        m.logs.push(data);
        if (m.logs.length > 600) m.logs.splice(0, m.logs.length - 600);
        m.pendingLogLines.push(data);
        if (!m.logFlushTimer) {
            m.logFlushTimer = setTimeout(() => {
                m.logFlushTimer = undefined;
                flushLogBatch(m);
            }, 300);
        }
        // Track Minekube endpoint without touching SQLite on the remote agent, and push over WS tunnel!
        const detectedEp = ingestMinekubeLogLine(uuid, data, true);
        if (detectedEp) {
            pushTunnelNetworkHint(uuid, detectedEp);
        }
        const boreMatch = data.match(/\b(bore\.pub:\d{2,5})\b/i);
        if (boreMatch) {
            pushTunnelNetworkHint(uuid, undefined, boreMatch[1].toLowerCase());
        }
        // Track online player join/leave
        const clean = data.replace(/\u001b\[[0-9;]*m/g, '');
        const joinM = clean.match(/:\s*([A-Za-z0-9_]{2,16})\s+joined the game/i);
        if (joinM) m.onlinePlayers.add(joinM[1]);
        const leftM = clean.match(/:\s*([A-Za-z0-9_]{2,16})\s+left the game/i);
        if (leftM) m.onlinePlayers.delete(leftM[1]);
    }
    for (const cb of m.subscribers) {
        try { cb(ev, data); } catch {}
    }
}

function setState(uuid: string, state: ServerState): void {
    const m = getManaged(uuid);
    if (state === 'offline') {
        m.onlinePlayers.clear();
        m.cpuSample = undefined;
        m.lastCpuPct = 0;
        pushTunnelNetworkHint(uuid, undefined, null);
    }
    m.state = state;
    emitEvent(uuid, 'status', state);
}

const lastPushedEndpoint = new Map<string, string>();
function pushTunnelNetworkHint(uuid: string, endpoint?: string | null, boreEndpoint?: string | null): void {
    if (!activeTunnelWs || activeTunnelWs.readyState !== WebSocket.OPEN) return;
    const payload: Record<string, any> = { type: 'minekube_endpoint', uuid };
    let shouldSend = false;
    if (typeof endpoint === 'string' && endpoint.trim()) {
        const clean = endpoint.trim().toLowerCase();
        if (lastPushedEndpoint.get(uuid) !== clean) {
            lastPushedEndpoint.set(uuid, clean);
            payload.endpoint = clean;
            shouldSend = true;
        }
    }
    if (boreEndpoint !== undefined) {
        payload.boreEndpoint = boreEndpoint;
        shouldSend = true;
    }
    if (shouldSend) {
        try {
            activeTunnelWs.send(JSON.stringify(payload));
        } catch {}
    }
}

function invalidateDiskCache(uuid: string): void {
    diskCache.delete(uuid);
}

async function computeDirBytesAsync(dir: string): Promise<number> {
    let total = 0;
    const visitedDirs = new Set<string>();
    try {
        visitedDirs.add(await fs.promises.realpath(dir));
    } catch {
        visitedDirs.add(path.resolve(dir));
    }
    const stack = [dir];
    let visited = 0;
    while (stack.length > 0 && visited < 150_000) {
        const current = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const e of entries) {
            visited += 1;
            const full = path.join(current, e.name);
            try {
                if (e.isSymbolicLink()) {
                    const st = await fs.promises.stat(full);
                    if (st.isDirectory()) {
                        const real = await fs.promises.realpath(full);
                        if (!visitedDirs.has(real)) {
                            visitedDirs.add(real);
                            stack.push(full);
                        }
                    } else if (st.isFile()) {
                        total += st.size;
                    }
                    continue;
                }
                if (e.isDirectory()) {
                    stack.push(full);
                } else if (e.isFile()) {
                    const st = await fs.promises.stat(full);
                    total += st.size;
                }
            } catch {
                // skip transient or broken symlink files
            }
        }
    }
    return total;
}

async function getCachedDiskBytesAsync(uuid: string, waitMs = 1500): Promise<number> {
    const now = Date.now();
    const cached = diskCache.get(uuid);
    if (cached && cached.at > 0 && now - cached.at < 25_000) {
        return cached.bytes;
    }
    const dir = getServerDir(uuid);
    if (!cached?.pending) {
        const entry = { bytes: cached?.bytes || 0, at: cached?.at || 0, pending: true };
        diskCache.set(uuid, entry);
        const job = computeDirBytesAsync(dir)
            .then((bytes) => {
                diskCache.set(uuid, { bytes, at: Date.now(), pending: false });
                return bytes;
            })
            .catch(() => {
                diskCache.set(uuid, { bytes: entry.bytes, at: Date.now(), pending: false });
                return entry.bytes;
            });
        // On cold cache, wait briefly so the very first Dashboard fetch shows real MB/GB instead of 0 B!
        if (!cached || cached.at === 0) {
            return Promise.race([
                job,
                new Promise<number>((resolve) => setTimeout(() => resolve(diskCache.get(uuid)?.bytes || 0), waitMs)),
            ]);
        }
    }
    return cached?.bytes || 0;
}

function readProcMemoryBytes(pid: number): number {
    if (process.platform !== 'linux') return 0;
    try {
        const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        const rss = status.match(/VmRSS:\s+(\d+)\s+kB/);
        if (rss) return Number(rss[1]) * 1024;
    } catch {
        // ignore
    }
    return 0;
}

function readProcCpuPercent(m: ManagedServer, pid: number): number {
    if (process.platform !== 'linux') return 0;
    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        // Handle process names with spaces/parens by finding last `)`
        const closeParen = stat.lastIndexOf(')');
        if (closeParen === -1) return m.lastCpuPct;
        const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
        // After ')': index 11 = utime, 12 = stime, 13 = cutime, 14 = cstime
        const utime = Number(fields[11] || 0);
        const stime = Number(fields[12] || 0);
        const cutime = Number(fields[13] || 0);
        const cstime = Number(fields[14] || 0);
        const procTicks = utime + stime + cutime + cstime;
        const now = Date.now();
        if (m.cpuSample && now > m.cpuSample.timeMs) {
            const deltaTicks = Math.max(0, procTicks - m.cpuSample.procTicks);
            const deltaSec = (now - m.cpuSample.timeMs) / 1000;
            const pct = (deltaTicks / CLK_TCK / deltaSec) * 100;
            m.lastCpuPct = Math.round(Math.max(0, Math.min(pct, os.cpus().length * 100)) * 10) / 10;
        }
        m.cpuSample = { procTicks, timeMs: now };
        return m.lastCpuPct;
    } catch {
        return 0;
    }
}

function clearOrphanMinecraftOnPort(port: number, uuid: string): void {
    if (!isValidServerPort(port) || process.platform !== 'linux') return;
    try {
        const out = execFileSync('sh', ['-c', `ss -tlnp 2>/dev/null | grep ":${port} " || true`], {
            encoding: 'utf8',
            timeout: 2000,
        });
        const pidMatches = [...out.matchAll(/pid=(\d+)/g)];
        for (const match of pidMatches) {
            const pid = Number(match[1]);
            if (!pid || pid === process.pid) continue;
            // ONLY kill if it's an orphaned java/minecraft process (never touch unrelated system daemons!)
            // AND never kill another currently managed server's PID!
            let ownedByOtherManaged = false;
            for (const [otherUuid, other] of servers.entries()) {
                if (otherUuid !== uuid && other.proc?.pid === pid) {
                    ownedByOtherManaged = true;
                    break;
                }
            }
            if (ownedByOtherManaged) {
                throw new Error(`Port ${port} is already in use by another running Astro Cloud server on this node. Assign a unique port allocation in the Network tab.`);
            }
            if (isProcessAliveAndMine(pid, uuid)) {
                try { process.kill(pid, 'SIGTERM'); } catch {}
            }
        }
    } catch (err) {
        if ((err as Error).message.includes('already in use by another')) throw err;
    }
}

function ensurePortInServerProperties(serverDir: string, port: number, name: string): void {
    if (!isValidServerPort(port)) return;
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        if (!fs.existsSync(propsPath)) {
            const lowSpec = (os.cpus()?.length || 1) <= 2 || detectHostMemoryLimitMb() <= 4096;
            const perfLines = lowSpec
                ? 'view-distance=6\nsimulation-distance=5\nmax-tick-time=120000\nnetwork-compression-threshold=256\n'
                : 'max-tick-time=90000\nnetwork-compression-threshold=256\n';
            fs.writeFileSync(
                propsPath,
                `# Generated by Astro Cloud v4.0\nserver-port=${port}\nquery.port=${port}\nserver-ip=0.0.0.0\nmotd=${String(name || 'Astro Cloud Server').replace(/[\r\n]/g, ' ')}\nenforce-secure-profile=false\n${perfLines}`
            );
            return;
        }
        let raw = fs.readFileSync(propsPath, 'utf8');
        if (/^server-port=/m.test(raw)) {
            raw = raw.replace(/^server-port=.*$/m, `server-port=${port}`);
        } else {
            raw = `${raw.trimEnd()}\nserver-port=${port}\n`;
        }
        if (/^query\.port=/m.test(raw)) {
            raw = raw.replace(/^query\.port=.*$/m, `query.port=${port}`);
        }
        fs.writeFileSync(propsPath, raw);
    } catch {
        // ignore
    }
}

function waitForExit(uuid: string, timeoutMs = 20_000): Promise<boolean> {
    return new Promise((resolve) => {
        const start = Date.now();
        const check = () => {
            const m = getManaged(uuid);
            const orphan = detectOrphanPid(uuid);
            if (!m.proc && !orphan && m.state === 'offline') {
                resolve(true);
                return;
            }
            if (Date.now() - start >= timeoutMs) {
                resolve(false);
                return;
            }
            setTimeout(check, 250);
        };
        check();
    });
}

async function stopServerGracefully(uuid: string, forceKill = false): Promise<void> {
    const m = getManaged(uuid);
    m.manualStop = true;
    if (m.restartTimer) {
        clearTimeout(m.restartTimer);
        m.restartTimer = undefined;
    }
    if (m.startFallbackTimer) {
        clearTimeout(m.startFallbackTimer);
        m.startFallbackTimer = undefined;
    }

    const orphanPid = !m.proc ? detectOrphanPid(uuid) : null;
    if (!m.proc && !orphanPid) {
        setState(uuid, 'offline');
        return;
    }

    setState(uuid, 'stopping');
    try { stopCrackedBoreTunnel(uuid); } catch {}

    const killProcSafe = (proc: ChildProcess, sig: NodeJS.Signals) => {
        try {
            if (DETACH_ON_SHUTDOWN && proc.pid && process.platform !== 'win32') {
                try { process.kill(-proc.pid, sig); } catch {}
            }
            proc.kill(sig);
        } catch {}
    };

    if (m.proc) {
        const procRef = m.proc;
        if (forceKill) {
            emitEvent(uuid, 'console output', '[astro-node] Force killing server process (SIGKILL)...');
            killProcSafe(procRef, 'SIGKILL');
            await waitForExit(uuid, 4500);
            if (m.proc === procRef) m.proc = null;
            fs.rmSync(getPidFilePath(uuid), { force: true });
            setState(uuid, 'offline');
            return;
        }
        emitEvent(uuid, 'console output', '[astro-node] Sending graceful stop command...');
        const isProxy =
            fs.existsSync(path.join(getServerDir(uuid), 'velocity.toml')) ||
            (fs.existsSync(path.join(getServerDir(uuid), 'config.yml')) && !fs.existsSync(path.join(getServerDir(uuid), 'server.properties')));
        try {
            procRef.stdin?.write(isProxy ? 'end\n' : 'stop\n');
        } catch {}
        const exitedClean = await waitForExit(uuid, 16_000);
        if (!exitedClean && m.proc === procRef) {
            emitEvent(uuid, 'console output', '[astro-node] Graceful stop timed out; sending SIGTERM...');
            killProcSafe(procRef, 'SIGTERM');
            const exitedTerm = await waitForExit(uuid, 5000);
            if (!exitedTerm && m.proc === procRef) {
                emitEvent(uuid, 'console output', '[astro-node] Sending SIGKILL...');
                killProcSafe(procRef, 'SIGKILL');
                await waitForExit(uuid, 3000);
            }
        }
        if (m.proc === procRef) m.proc = null;
        fs.rmSync(getPidFilePath(uuid), { force: true });
        if (m.state !== 'offline') setState(uuid, 'offline');
    } else if (orphanPid) {
        emitEvent(uuid, 'console output', `[astro-node] Stopping detached process (PID ${orphanPid})...`);
        try { process.kill(orphanPid, forceKill ? 'SIGKILL' : 'SIGTERM'); } catch {}
        const deadline = Date.now() + (forceKill ? 3000 : 12_000);
        while (Date.now() < deadline && isProcessAliveAndMine(orphanPid, uuid)) {
            await new Promise((r) => setTimeout(r, 250));
        }
        if (isProcessAliveAndMine(orphanPid, uuid)) {
            try { process.kill(orphanPid, 'SIGKILL'); } catch {}
        }
        fs.rmSync(getPidFilePath(uuid), { force: true });
        setState(uuid, 'offline');
    }
}

async function startServerProcess(uuid: string, meta: Record<string, any>): Promise<void> {
    if (startingLocks.has(uuid)) {
        emitEvent(uuid, 'console output', '[astro-node] Start already in progress; ignoring duplicate click.');
        return;
    }
    const m = getManaged(uuid);
    if (m.proc || (m.state === 'running' && detectOrphanPid(uuid))) {
        emitEvent(uuid, 'status', m.state);
        return;
    }

    startingLocks.add(uuid);
    m.manualStop = false;
    m.lastMeta = meta;

    try {
        const dir = getServerDir(uuid);
        const sw = String(meta.software || 'paper').toLowerCase();
        const mcVer = String(meta.mcVersion || 'latest');
        const jar = sanitizeJarFilename(meta.jarFile, 'server.jar');
        const port = isValidServerPort(meta.port) ? Number(meta.port) : 25565;
        const name = String(meta.name || 'Astro Cloud Server');
        const memMb = Math.max(0, Number(meta.memory || 0));

        clearOrphanMinecraftOnPort(port, uuid);
        setState(uuid, 'starting');
        const cp = process.env.CONSOLE_PREFIX || 'container@panel~';
        emitEvent(uuid, 'console output', `${cp} Preparing server on remote node (port ${port})...`);

        // Ensure EULA accepted & unique server port written
        const eulaPath = path.join(dir, 'eula.txt');
        if (!fs.existsSync(eulaPath)) {
            fs.writeFileSync(eulaPath, 'eula=true\n');
        }
        ensurePortInServerProperties(dir, port, name);

        const jarPath = path.join(dir, jar);
        if (!fs.existsSync(jarPath) && !fs.existsSync(path.join(dir, 'run.sh'))) {
            emitEvent(uuid, 'console output', `[astro-node] Downloading ${sw} (${mcVer})...`);
            await installMinecraftServer({
                serverDir: dir,
                software: sw as SupportedSoftware,
                mcVersion: mcVer,
                jarFile: jar,
                serverPort: port,
                serverName: name,
                acceptEula: true,
                onLog: (l) => emitEvent(uuid, 'console output', l),
            });
            invalidateDiskCache(uuid);
        }

        // Ensure enforce-secure-profile=false is kept compatible with Cracked/offline clients (Minekube Connect removed)
        try {
            const pPath = path.join(dir, 'server.properties');
            if (fs.existsSync(pPath)) {
                let raw = fs.readFileSync(pPath, 'utf8');
                if (!/^enforce-secure-profile=/m.test(raw)) {
                    fs.writeFileSync(pPath, `${raw.trimEnd()}\nenforce-secure-profile=false\n`);
                }
            }
        } catch {}

        // Auto-boot any saved Cloudflare Zero Trust tunnel for this remote server
        try {
            const cfFile = path.join(dir, '.astro-cf-tunnel.json');
            if (fs.existsSync(cfFile)) {
                const savedCf = JSON.parse(fs.readFileSync(cfFile, 'utf8'));
                if (savedCf?.token) {
                    void startServerCfTunnel(uuid, String(savedCf.token), String(savedCf.hostname || ''), true)
                        .then((r) => {
                            if (r.active && r.hostname) {
                                emitEvent(uuid, 'console output', `[Cloudflare] Tunnel active: ${r.hostname}`);
                            }
                        })
                        .catch(() => {});
                }
            }
        } catch {}

        // If Cracked / Offline mode is enabled, also auto-start direct Bore.pub TCP tunnel (instant NAT bypass fallback!)
        const isOnlineMode = readServerOnlineMode(dir);
        if (!isOnlineMode) {
            emitEvent(uuid, 'console output', '[astro-node] Cracked + Online mode active (online-mode=false).');
            void startCrackedBoreTunnel(uuid, port)
                .then((b) => {
                    if (b.endpoint) {
                        emitEvent(uuid, 'console output', `[Direct IP] Cracked + Premium instant TCP IP ready: ${b.endpoint}`);
                    }
                })
                .catch(() => {});
        }

        let javaBin = 'java';
        try {
            const imgStr = String(meta.image || 'java:auto');
            const javaCheck = await ensureJavaRuntime(
                { requestedImage: imgStr, mcVersion: mcVer },
                (l) => emitEvent(uuid, 'console output', l)
            );
            if (javaCheck.runtime?.path) javaBin = javaCheck.runtime.path;
        } catch (err) {
            emitEvent(uuid, 'console output', `[astro-node] Java auto-select note: ${(err as Error).message}; using system java`);
        }

        // Respect container cgroup v1/v2 memory limits AND reserve headroom for OS + astro-node + JVM off-heap metaspace!
        const totalHostMb = detectHostMemoryLimitMb();
        const hostReserveMb = Math.max(512, Math.floor(totalHostMb * 0.28));
        const maxHostHeapMb = Math.max(384, totalHostMb - hostReserveMb);
        const safeUnlimitedMb = Math.max(512, Math.floor(totalHostMb * 0.58));
        const serverHeapCeiling = memMb > 0 ? Math.max(384, Math.floor(memMb * 0.82)) : Math.min(4096, safeUnlimitedMb);
        const xmxMb = Math.min(serverHeapCeiling, maxHostHeapMb);
        const xmsMb = Math.min(384, Math.max(192, Math.floor(xmxMb / 4)));
        const cpuCount = Math.max(1, os.cpus()?.length || 1);

        // Disable Paper's auto-start Spark background profiler on 1-2 vCPU / <=4GB VPSes (fixes SparksFly 10s freeze warnings; /spark still works manually!)
        if (tuneLowCpuPaperSpark(dir, sw)) {
            emitEvent(uuid, 'console output', '[astro-node] Low-CPU tuning active: disabled Spark auto-profiler on boot (/spark still works manually).');
        }

        const javaArgs = [
            `-Xms${xmsMb}M`,
            `-Xmx${xmxMb}M`,
            '-XX:+UseG1GC',
            '-XX:+ParallelRefProcEnabled',
            '-XX:MaxGCPauseMillis=200',
            '-XX:+UnlockExperimentalVMOptions',
            '-XX:+DisableExplicitGC',
            '-XX:+UseStringDeduplication',
            '-XX:+ExitOnOutOfMemoryError',
            ...(cpuCount <= 2 ? ['-XX:ConcGCThreads=1', `-XX:ParallelGCThreads=${Math.min(2, cpuCount)}`] : []),
            '-Djava.awt.headless=true',
            '-Djava.net.preferIPv4Stack=true',
            '-Dterminal.jline=false',
            '-Dterminal.ansi=true',
            '-jar',
            jar,
            ...(sw === 'velocity' || sw === 'bungeecord' ? [] : ['nogui']),
        ];

        // If the user clicked Stop/Kill while Paper/Java/Minekube was still downloading, abort cleanly before spawning JVM!
        if (m.manualStop) {
            emitEvent(uuid, 'console output', '[astro-node] Startup cancelled because Stop was requested.');
            setState(uuid, 'offline');
            return;
        }

        const useRunSh = !fs.existsSync(jarPath) && fs.existsSync(path.join(dir, 'run.sh'));
        const spawnCmd = useRunSh ? 'bash' : javaBin;
        const spawnArgs = useRunSh ? ['run.sh', 'nogui'] : javaArgs;

        emitEvent(uuid, 'console output', `${process.env.CONSOLE_PREFIX || 'container@panel~'} ${path.basename(spawnCmd)} -Xms${xmsMb}M -Xmx${xmxMb}M ...`);

        const child = spawn(spawnCmd, spawnArgs, {
            cwd: dir,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: DETACH_ON_SHUTDOWN,
            env: {
                PATH: `${path.dirname(javaBin)}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`,
                HOME: dir,
                TERM: 'xterm-256color',
                LANG: 'en_US.UTF-8',
                LC_ALL: 'en_US.UTF-8',
            },
        });

        m.proc = child;
        m.startedAt = Date.now();
        m.cpuSample = undefined;
        m.lastCpuPct = 0;

        if (child.pid) {
            protectHostFromChildProcess(child.pid);
            fs.writeFileSync(getPidFilePath(uuid), String(child.pid));
        }

        let stdoutCarry = '';
        let stderrCarry = '';
        const createChunkHandler = (isStderr: boolean) => (buf: Buffer) => {
            const text = (isStderr ? stderrCarry : stdoutCarry) + buf.toString('utf8');
            const lines = text.split(/\r?\n/);
            const carry = lines.pop() || '';
            if (isStderr) stderrCarry = carry;
            else stdoutCarry = carry;

            for (const rawLine of lines) {
                if (!rawLine) continue;
                emitEvent(uuid, 'console output', rawLine);
                const plain = rawLine.replace(/\u001b\[[0-9;]*m/g, '');
                void ingestMinekubeLogLine(uuid, plain, true);
                if (m.state === 'starting') {
                    if (
                        /\bDone \([^)]+\)! For help/i.test(plain) ||
                        /Listening on \//i.test(plain) ||
                        /Connected to Minekube/i.test(plain)
                    ) {
                        if (m.startFallbackTimer) {
                            clearTimeout(m.startFallbackTimer);
                            m.startFallbackTimer = undefined;
                        }
                        setState(uuid, 'running');
                    }
                }
            }
        };

        child.stdout?.on('data', createChunkHandler(false));
        child.stderr?.on('data', createChunkHandler(true));

        child.on('error', (err) => {
            emitEvent(uuid, 'console output', `[astro-node] Process launch error: ${err.message}`);
            m.proc = null;
            fs.rmSync(getPidFilePath(uuid), { force: true });
            setState(uuid, 'offline');
        });

        child.on('exit', (code, sig) => {
            if (m.startFallbackTimer) {
                clearTimeout(m.startFallbackTimer);
                m.startFallbackTimer = undefined;
            }
            m.proc = null;
            m.startedAt = 0;
            fs.rmSync(getPidFilePath(uuid), { force: true });
            const wasManual = m.manualStop;
            stopCrackedBoreTunnel(uuid);
            setState(uuid, 'offline');
            emitEvent(uuid, 'console output', `${process.env.CONSOLE_PREFIX || 'container@panel~'} Server stopped (code=${code ?? 'null'}, signal=${sig ?? 'none'}).`);
            flushLogBatch(m);

            // Auto-restart on unexpected crash (up to 3 times within 90s)
            if (!wasManual && code !== 0 && sig !== 'SIGKILL' && m.lastMeta) {
                const now = Date.now();
                m.crashTimestamps = m.crashTimestamps.filter((t) => now - t < 90_000);
                m.crashTimestamps.push(now);
                if (m.crashTimestamps.length <= 3) {
                    emitEvent(
                        uuid,
                        'console output',
                        `[astro-node] Unexpected exit detected (crash ${m.crashTimestamps.length}/3). Auto-restarting in 4s...`
                    );
                    m.restartTimer = setTimeout(() => {
                        m.restartTimer = undefined;
                        if (!m.manualStop && !m.proc) {
                            void startServerProcess(uuid, m.lastMeta!).catch((e) =>
                                emitEvent(uuid, 'console output', `[astro-node] Auto-restart failed: ${(e as Error).message}`)
                            );
                        }
                    }, 4000);
                } else {
                    emitEvent(
                        uuid,
                        'console output',
                        '[astro-node] Server crashed 3+ times in 90s. Auto-restart paused so you can inspect console errors.'
                    );
                }
            }
        });

        // Smart 60s fallback only if JVM stays alive without emitting standard "Done!" line
        m.startFallbackTimer = setTimeout(() => {
            m.startFallbackTimer = undefined;
            if (m.proc && m.state === 'starting') {
                setState(uuid, 'running');
            }
        }, 60_000);
    } catch (err) {
        emitEvent(uuid, 'console output', `[astro-node] Startup failed: ${(err as Error).message}`);
        setState(uuid, 'offline');
        throw err;
    } finally {
        startingLocks.delete(uuid);
    }
}

function authMiddleware(req: Request, res: Response, next: () => void): void {
    const auth = String(req.headers.authorization || '');
    const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!supplied || !safeEqual(supplied, EXPECTED_AUTH)) {
        res.status(401).json({ error: 'Unauthorized node agent token' });
        return;
    }
    next();
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50mb' }));
app.use(express.text({ type: 'text/plain', limit: '50mb' }));

app.get('/health', (_req, res) => {
    res.json({
        ok: true,
        version: AGENT_VERSION,
        hostname: os.hostname(),
        cpus: os.cpus().length,
        totalMemMb: detectHostMemoryLimitMb(),
        freeMemMb: Math.round(os.freemem() / 1024 / 1024),
        activeServers: Array.from(servers.values()).filter((s) => s.state === 'running' || s.state === 'starting').length,
    });
});

app.use('/agent', authMiddleware);

// ==================== DISCOVER DISK SERVERS (ZERO-DATA-LOSS RECOVERY) ====================

app.get('/agent/servers/discover', (req: Request, res: Response) => {
    try {
        const extraPath = sanitizeExtraScanRoot(typeof req.query?.extraPath === 'string' ? req.query.extraPath : null);
        const roots = getStandardServerScanRoots(SERVERS_DIR, process.cwd(), extraPath);
        const discovered = scanRootsForDiskServers(roots).map((item) => {
            const m = servers.get(item.uuid);
            const pid = m?.proc?.pid || detectOrphanPid(item.uuid);
            return {
                ...item,
                running: Boolean(pid || m?.state === 'running' || m?.state === 'starting'),
                inPrimaryDir: path.resolve(item.sourceRoot) === path.resolve(SERVERS_DIR),
            };
        });
        res.json({ ok: true, serversDir: SERVERS_DIR, extraPath: extraPath || null, servers: discovered });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

// Zero-copy symlink helper when recovering a server found inside a legacy or custom admin-scanned directory
app.post('/agent/servers/link-disk', (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(String(req.body?.uuid || ''));
        const sourceRoot = typeof req.body?.sourceRoot === 'string' ? req.body.sourceRoot : '';
        const extraRoot = sanitizeExtraScanRoot(typeof req.body?.extraRoot === 'string' ? req.body.extraRoot : null);
        const result = ensureServerDirLinked(SERVERS_DIR, uuid, sourceRoot, extraRoot);
        res.json({ ok: true, ...result });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

// ==================== POWER, COMMANDS, STATS, DELETE ====================

app.get('/agent/servers/:uuid/resources', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const m = getManaged(uuid);
    const pid = m.proc?.pid || detectOrphanPid(uuid);
    if (!pid && m.state !== 'offline' && !startingLocks.has(uuid)) {
        m.state = 'offline';
    } else if (pid && m.state === 'offline') {
        m.state = 'running';
    }
    const memBytes = pid ? readProcMemoryBytes(pid) : 0;
    const cpuAbsolute = pid ? readProcCpuPercent(m, pid) : 0;
    const diskBytes = await getCachedDiskBytesAsync(uuid, 1500);
    const hints = getLiveServerNetworkHints(uuid, getServerDir(uuid));
    if (hints.bore_endpoint) {
        pushTunnelNetworkHint(uuid, null, hints.bore_endpoint);
    }

    res.json({
        state: m.state,
        is_suspended: false,
        pid: pid || null,
        memory_bytes: memBytes,
        memory_limit_bytes: Number(m.lastMeta?.memory || 0) * 1024 * 1024,
        cpu_absolute: cpuAbsolute,
        disk_bytes: diskBytes,
        network: { rx_bytes: 0, tx_bytes: 0 },
        uptime: m.startedAt && (m.state === 'running' || m.state === 'starting') ? Date.now() - m.startedAt : 0,
        tps: m.state === 'running' ? 20.0 : 0,
        players: Array.from(m.onlinePlayers),
        minekub_endpoint: hints.minekub_endpoint,
        bore_endpoint: hints.bore_endpoint,
        online_mode: hints.online_mode,
    });
});

app.get('/agent/servers/:uuid/players', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const m = getManaged(uuid);
    const readJsonArr = (file: string) => {
        try {
            const p = path.join(dir, file);
            return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : [];
        } catch {
            return [];
        }
    };
    res.json({
        online: Array.from(m.onlinePlayers),
        ops: readJsonArr('ops.json'),
        whitelist: readJsonArr('whitelist.json'),
        bannedPlayers: readJsonArr('banned-players.json'),
        bannedIps: readJsonArr('banned-ips.json'),
    });
});

app.post('/agent/servers/:uuid/players/action', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const m = getManaged(uuid);
    const action = String(req.body?.action || '').trim();
    if (!m.proc?.stdin?.writable) {
        res.status(409).json({ error: 'Server must be running to execute player actions.' });
        return;
    }
    try {
        const built = playerManager.buildPlayerCommand(action, req.body || {});
        m.proc.stdin.write(built.command + '\n');
        res.json({ ok: true, command: built.command, summary: built.eventSummary });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/power', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const action = String(req.body?.action || req.body?.signal || '').toLowerCase();
    const meta = req.body?.serverMeta || {};

    try {
        if (action === 'start') {
            saveDesiredRunningServer(uuid, meta);
            void startServerProcess(uuid, meta).catch((e) =>
                emitEvent(uuid, 'console output', `[astro-node] Start error: ${(e as Error).message}`)
            );
        } else if (action === 'stop') {
            clearDesiredRunningServer(uuid);
            void stopServerGracefully(uuid, false);
        } else if (action === 'kill') {
            clearDesiredRunningServer(uuid);
            await stopServerGracefully(uuid, true);
        } else if (action === 'restart') {
            saveDesiredRunningServer(uuid, meta);
            void (async () => {
                await stopServerGracefully(uuid, false);
                await new Promise((r) => setTimeout(r, 800));
                await startServerProcess(uuid, meta);
            })().catch((e) => emitEvent(uuid, 'console output', `[astro-node] Restart error: ${(e as Error).message}`));
        } else {
            res.status(400).json({ error: `Unknown power action: ${action}` });
            return;
        }
        res.status(204).end();
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/command', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const cmd = String(req.body?.command || '');
    const m = getManaged(uuid);
    if (m.proc?.stdin?.writable) {
        m.proc.stdin.write(cmd + '\n');
        res.status(204).end();
        return;
    }
    res.status(409).json({ error: 'Server console is not running or attached on this node.' });
});

app.delete('/agent/servers/:uuid', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    try {
        await stopServerGracefully(uuid, true);
        stopCrackedBoreTunnel(uuid);
        await stopServerCfTunnel(uuid, true);
        servers.delete(uuid);
        diskCache.delete(uuid);
        await Promise.allSettled([
            fs.promises.rm(path.join(SERVERS_DIR, uuid), { recursive: true, force: true }),
            fs.promises.rm(path.join(BACKUPS_DIR, uuid), { recursive: true, force: true }),
            fs.promises.rm(getLogFilePath(uuid), { force: true }),
            fs.promises.rm(`${getLogFilePath(uuid)}.old`, { force: true }),
        ]);
        res.status(204).end();
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

// ==================== SOFTWARE & PLUGINS ====================

app.post('/agent/servers/:uuid/software', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const { software, mcVersion, jarFile, port, name, wipeOldJar, wipeWorld } = req.body || {};
    try {
        const safeJar = sanitizeJarFilename(jarFile, 'server.jar');
        await stopServerGracefully(uuid, false);

        if (wipeOldJar) {
            const targetJar = path.join(dir, safeJar);
            if (fs.existsSync(targetJar)) await fs.promises.rm(targetJar, { force: true });
        }
        if (wipeWorld) {
            for (const w of ['world', 'world_nether', 'world_the_end']) {
                const wp = path.join(dir, w);
                if (fs.existsSync(wp)) await fs.promises.rm(wp, { recursive: true, force: true });
            }
        }
        const result = await installMinecraftServer({
            serverDir: dir,
            software: String(software || 'paper') as SupportedSoftware,
            mcVersion: String(mcVersion || 'latest'),
            jarFile: safeJar,
            serverPort: isValidServerPort(port) ? Number(port) : 25565,
            serverName: String(name || 'Astro Cloud Server'),
            acceptEula: true,
            onLog: (l) => emitEvent(uuid, 'console output', l),
        });
        invalidateDiskCache(uuid);
        res.json({ ok: true, installedMcVersion: result.installedMcVersion, result });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.get('/agent/servers/:uuid/plugins', (req: Request, res: Response) => {
    const dir = getServerDir(req.params.uuid);
    const sw = String(req.query.software || 'paper');
    const folder = ['fabric', 'forge', 'neoforge'].includes(sw.toLowerCase()) ? 'mods' : 'plugins';
    const targetDir = path.join(dir, folder);
    const items: Array<{ name: string; size: number; modifiedAt: string }> = [];
    if (fs.existsSync(targetDir)) {
        for (const e of fs.readdirSync(targetDir, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith('.jar')) continue;
            try {
                const st = fs.statSync(path.join(targetDir, e.name));
                items.push({ name: e.name, size: st.size, modifiedAt: st.mtime.toISOString() });
            } catch {}
        }
    }
    res.json({ folder, items });
});

const handleRemotePluginInstall = async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const { projectId, software, mcVersion, versionId } = req.body || {};
    try {
        const out = await installModrinthProject(
            String(projectId),
            dir,
            String(software || 'paper'),
            mcVersion ? String(mcVersion) : undefined,
            versionId ? String(versionId) : undefined
        );
        invalidateDiskCache(uuid);
        res.json({ ok: true, ...out, version: out.versionNumber });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
};
app.post('/agent/servers/:uuid/plugins', handleRemotePluginInstall);
app.post('/agent/servers/:uuid/plugins/install', handleRemotePluginInstall);

app.delete('/agent/servers/:uuid/plugins/:filename', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const folder = req.query.folder === 'mods' ? 'mods' : 'plugins';
    const base = path.basename(String(req.params.filename || ''));
    if (!base || base === '.' || base === '..') {
        res.status(400).json({ error: 'Invalid plugin filename' });
        return;
    }
    const target = resolveServerPath(dir, `/${folder}/${base}`, false);
    if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    invalidateDiskCache(uuid);
    res.status(204).end();
});

// ==================== MINEKUBE CONNECT, TOKEN, BORE, CF TUNNEL ====================

app.get('/agent/servers/:uuid/minekube', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const sw = String(req.query.software || 'paper');
    res.json(getMinekubeStatus(uuid, dir, sw));
});

app.post('/agent/servers/:uuid/minekube', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const { software, customEndpoint, token, onlineMode } = req.body || {};
    try {
        const out = await installMinekubeConnect(
            uuid,
            dir,
            String(software || 'paper'),
            customEndpoint ? String(customEndpoint) : undefined,
            {
                skipDbUpdate: true,
                token: token !== undefined ? String(token) : undefined,
                onlineMode: typeof onlineMode === 'boolean' ? onlineMode : undefined,
            }
        );
        invalidateDiskCache(uuid);
        res.json({ ok: true, ...out });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/minekube/token', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    try {
        const hasTokenField = req.body?.token !== undefined;
        const token = String(req.body?.token ?? '');
        const clearToken = Boolean(req.body?.clearToken);
        const shouldWriteToken = clearToken || (hasTokenField && token.trim().length > 0);
        const customEndpoint = req.body?.customEndpoint ? String(req.body.customEndpoint) : undefined;
        let result: { hasToken?: boolean } = {};
        if (shouldWriteToken) {
            result = saveMinekubeToken(dir, clearToken ? '' : token);
        }
        const onlineMode = readServerOnlineMode(dir);
        const diagnostics = syncMinekubeOfflineMode(dir, onlineMode, customEndpoint);
        res.json({ ok: true, hasToken: result.hasToken ?? diagnostics.hasToken, diagnostics });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/minekube/repair', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const onlineMode = typeof req.body?.onlineMode === 'boolean' ? req.body.onlineMode : readServerOnlineMode(dir);
    const diagnostics = syncMinekubeOfflineMode(dir, onlineMode);
    res.json({ ok: true, diagnostics });
});

app.delete('/agent/servers/:uuid/minekube', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    await removeMinekubeConnect(uuid, dir, { skipDbUpdate: true });
    invalidateDiskCache(uuid);
    res.status(204).end();
});

app.post('/agent/servers/:uuid/minekube/bore', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const port = Number(req.body?.port || 25565);
    try {
        const out = await startCrackedBoreTunnel(uuid, port);
        res.json(out);
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.delete('/agent/servers/:uuid/minekube/bore', (req: Request, res: Response) => {
    stopCrackedBoreTunnel(sanitizeUuid(req.params.uuid));
    res.status(204).end();
});

app.post('/agent/servers/:uuid/minekube/cf-tunnel', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const token = String(req.body?.token || '');
    const hostname = String(req.body?.hostname || '');
    try {
        const dir = getServerDir(uuid);
        const cfFile = path.join(dir, '.astro-cf-tunnel.json');
        if (token) {
            fs.writeFileSync(cfFile, JSON.stringify({ token, hostname }), { mode: 0o600 });
        } else {
            fs.rmSync(cfFile, { force: true });
        }
        const out = await startServerCfTunnel(uuid, token, hostname, true);
        res.json({ ok: true, ...out });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.delete('/agent/servers/:uuid/minekube/cf-tunnel', async (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    fs.rmSync(path.join(getServerDir(uuid), '.astro-cf-tunnel.json'), { force: true });
    await stopServerCfTunnel(uuid, true);
    res.status(204).end();
});

// ==================== ONLINE/OFFLINE MODE, MOTD & ICON ====================

app.get('/agent/servers/:uuid/online-mode', (req: Request, res: Response) => {
    const dir = getServerDir(req.params.uuid);
    const status = getMinekubeStatus(sanitizeUuid(req.params.uuid), dir);
    res.json({
        onlineMode: status.diagnostics.onlineMode,
        diagnostics: status.diagnostics,
    });
});

app.post('/agent/servers/:uuid/online-mode', (req: Request, res: Response) => {
    const uuid = sanitizeUuid(req.params.uuid);
    const dir = getServerDir(uuid);
    const onlineMode = Boolean(req.body?.onlineMode);
    fs.mkdirSync(dir, { recursive: true });
    const propsPath = path.join(dir, 'server.properties');
    let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
    const upsert = (k: string, v: string) => {
        const re = new RegExp(`^${k}=.*$`, 'm');
        if (re.test(raw)) raw = raw.replace(re, `${k}=${v}`);
        else raw = `${raw.trimEnd()}${raw.trimEnd() ? '\n' : ''}${k}=${v}\n`;
    };
    upsert('online-mode', onlineMode ? 'true' : 'false');
    upsert('enforce-secure-profile', 'false');
    fs.writeFileSync(propsPath, raw);
    const m = getManaged(uuid);
    res.json({
        ok: true,
        onlineMode,
        restartRequired: m.state === 'running' || m.state === 'starting',
        diagnostics: { onlineMode, enforceSecureProfile: false },
    });
});

app.get('/agent/servers/:uuid/motd', (req: Request, res: Response) => {
    const dir = getServerDir(req.params.uuid);
    const propsPath = path.join(dir, 'server.properties');
    let motd = 'A Minecraft Server — Powered by Astro Cloud';
    if (fs.existsSync(propsPath)) {
        const m = fs.readFileSync(propsPath, 'utf8').match(/^motd=(.*)$/m);
        if (m) motd = m[1];
    }
    const iconPath = path.join(dir, 'server-icon.png');
    res.json({ motd, hasIcon: fs.existsSync(iconPath) });
});

app.post('/agent/servers/:uuid/motd', (req: Request, res: Response) => {
    const dir = getServerDir(req.params.uuid);
    // Strip CR/LF to prevent server.properties newline injection
    const motd = String(req.body?.motd ?? '')
        .replace(/\r?\n/g, '\\n')
        .slice(0, 512);
    const propsPath = path.join(dir, 'server.properties');
    let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
    if (/^motd=/m.test(raw)) {
        raw = raw.replace(/^motd=.*$/m, `motd=${motd}`);
    } else {
        raw = `${raw.trimEnd()}\nmotd=${motd}\n`;
    }
    fs.writeFileSync(propsPath, raw);
    res.json({ ok: true, motd });
});

app.get('/agent/servers/:uuid/icon', (req: Request, res: Response) => {
    const iconPath = path.join(getServerDir(req.params.uuid), 'server-icon.png');
    if (!fs.existsSync(iconPath)) {
        res.status(404).json({ error: 'No icon found' });
        return;
    }
    const buf = fs.readFileSync(iconPath);
    res.json({ dataUrl: `data:image/png;base64,${buf.toString('base64')}` });
});

app.post('/agent/servers/:uuid/icon', async (req: Request, res: Response) => {
    const dir = getServerDir(req.params.uuid);
    const rawUrl = String(req.body?.imageUrl || req.body?.iconUrl || '').trim();
    const rawData = String(req.body?.imageData || req.body?.iconBase64 || '').trim();
    try {
        let buf: Buffer;
        if (rawData) {
            const b64 = rawData.includes(',') ? rawData.split(',')[1] : rawData;
            buf = Buffer.from(b64, 'base64');
            if (buf.length > 5 * 1024 * 1024) {
                res.status(400).json({ error: 'Server icon exceeds 5 MB limit.' });
                return;
            }
        } else if (rawUrl) {
            const fetched = await safeFetchBuffer(rawUrl, {
                maxBytes: 5 * 1024 * 1024,
                timeoutMs: 15_000,
                allowedContentTypes: ['image/'],
            });
            buf = fetched.buffer;
        } else {
            res.status(400).json({ error: 'Provide iconBase64/imageData or iconUrl/imageUrl' });
            return;
        }
        await fs.promises.writeFile(path.join(dir, 'server-icon.png'), buf);
        res.json({ ok: true, size: buf.length });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

// ==================== FULL SYMLINK-SAFE FILE MANAGER ====================

app.get('/agent/servers/:uuid/files/list', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const dir = normalizePosixPath(String(req.query.directory || '/'));
        const target = resolveServerPath(root, dir, true);
        const entries = await fs.promises.readdir(target, { withFileTypes: true });
        const list = [];
        for (const e of entries) {
            const full = path.join(target, e.name);
            try {
                // lstat handles broken symlinks gracefully instead of throwing and blanking the Files tab!
                const st = await fs.promises.lstat(full);
                const isSymlink = st.isSymbolicLink();
                let isDirectory = st.isDirectory();
                let isFile = st.isFile();
                let size = st.size;
                if (isSymlink) {
                    try {
                        const realSt = await fs.promises.stat(full);
                        isDirectory = realSt.isDirectory();
                        isFile = realSt.isFile();
                        size = realSt.size;
                    } catch {
                        isDirectory = false;
                        isFile = false;
                    }
                }
                const { mode, modeBits } = formatModeString(st.mode, isDirectory);
                list.push({
                    name: e.name,
                    mode,
                    modeBits,
                    isFile,
                    isDirectory,
                    isSymlink,
                    size: isFile ? size : 0,
                    createdAt: st.birthtime.toISOString(),
                    modifiedAt: st.mtime.toISOString(),
                });
            } catch {
                // skip unreadable transient entry
            }
        }
        list.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
        res.json(list);
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.get('/agent/servers/:uuid/files/contents', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const target = resolveServerPath(root, String(req.query.file || ''), true);
        const st = await fs.promises.stat(target);
        if (st.size > 15 * 1024 * 1024) {
            res.status(413).json({ error: 'File too large to open in text editor (>15 MB). Download it instead.' });
            return;
        }
        const content = await fs.promises.readFile(target, 'utf8');
        res.type('text/plain').send(content);
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.get('/agent/servers/:uuid/files/download', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const target = resolveServerPath(root, String(req.query.file || ''), true);
        const st = await fs.promises.stat(target);
        if (!st.isFile()) {
            res.status(400).json({ error: 'Cannot download a directory; compress it first.' });
            return;
        }
        if (st.size > 40 * 1024 * 1024) {
            res.status(413).json({ error: 'Remote download exceeds 40 MB tunnel cap.' });
            return;
        }
        const buf = await fs.promises.readFile(target);
        res.json({ filename: path.basename(target), size: buf.length, base64: buf.toString('base64') });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/upload', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const directory = normalizePosixPath(String(req.body?.directory || '/'));
        const filename = path.posix.basename(String(req.body?.filename || ''));
        const base64 = String(req.body?.base64 || '');
        if (!filename || filename === '.' || filename === '..') {
            res.status(400).json({ error: 'Invalid filename' });
            return;
        }
        const dest = resolveServerPath(root, path.posix.join(directory, filename), false);
        const buf = Buffer.from(base64, 'base64');
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        if (req.body?.append) {
            await fs.promises.appendFile(dest, buf);
        } else {
            await fs.promises.writeFile(dest, buf);
        }
        invalidateDiskCache(uuid);
        res.json({ ok: true, name: filename, size: buf.length });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/write', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const target = resolveServerPath(root, String(req.query.file || ''), false);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const content = typeof req.body === 'string' ? req.body : JSON.stringify(req.body, null, 2);
        await fs.promises.writeFile(target, content, 'utf8');
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/create-folder', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const name = String(req.body?.name || '').trim();
        if (!name || name.includes('..')) {
            res.status(400).json({ error: 'Invalid folder name' });
            return;
        }
        const target = resolveServerPath(root, path.posix.join(base, name), false);
        await fs.promises.mkdir(target, { recursive: true });
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.put('/agent/servers/:uuid/files/rename', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        for (const item of files) {
            const src = resolveServerPath(root, path.posix.join(base, String(item.from || '')), true);
            const dst = resolveServerPath(root, path.posix.join(base, String(item.to || '')), false);
            await fs.promises.mkdir(path.dirname(dst), { recursive: true });
            await fs.promises.rename(src, dst);
        }
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/copy', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const src = resolveServerPath(root, String(req.body?.location || ''), true);
        const dir = path.dirname(src);
        const ext = path.extname(src);
        const base = path.basename(src, ext);
        let candidate = path.join(dir, `${base} copy${ext}`);
        let idx = 1;
        while (fs.existsSync(candidate)) {
            candidate = path.join(dir, `${base} copy ${idx}${ext}`);
            idx += 1;
        }
        await fs.promises.cp(src, candidate, { recursive: true });
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/chmod', async (req: Request, res: Response) => {
    try {
        const root = getServerDir(req.params.uuid);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        for (const item of files) {
            const target = resolveServerPath(root, path.posix.join(base, String(item.file || '')), true);
            const modeInt = parseInt(String(item.mode || ''), 8);
            if (Number.isNaN(modeInt)) throw new Error(`Invalid file mode: ${item.mode}`);
            await fs.promises.chmod(target, modeInt);
        }
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/delete', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const rootReal = fs.realpathSync(root);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        for (const f of files) {
            const target = resolveServerPath(root, path.posix.join(base, String(f || '')), false);
            if (target === rootReal) throw new Error('Cannot delete server root directory');
            await fs.promises.rm(target, { recursive: true, force: true });
        }
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/compress', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const baseReal = resolveServerPath(root, base, true);
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        const rels = files.map((f: string) => {
            const r = resolveServerPath(root, path.posix.join(base, String(f)), true);
            return path.relative(baseReal, r);
        });
        const archiveName = `archive-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz`;
        const archivePath = resolveServerPath(root, path.posix.join(base, archiveName), false);
        await tar.c({ gzip: true, file: archivePath, cwd: baseReal }, rels);
        const st = await fs.promises.stat(archivePath);
        invalidateDiskCache(uuid);
        res.json({
            name: archiveName,
            size: st.size,
            isFile: true,
            isDirectory: false,
            createdAt: st.birthtime.toISOString(),
            modifiedAt: st.mtime.toISOString(),
        });
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/decompress', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const base = normalizePosixPath(String(req.body?.root || '/'));
        const baseReal = resolveServerPath(root, base, true);
        const file = String(req.body?.file || '');
        const archivePath = resolveServerPath(root, path.posix.join(base, file), true);

        if (file.toLowerCase().endsWith('.zip')) {
            const zip = new AdmZip(archivePath);
            const entries = zip.getEntries();
            if (entries.length > MAX_DECOMPRESS_ENTRIES) throw new Error('Archive exceeds entry limit.');
            let total = 0;
            for (const entry of entries) {
                const unixMode = (entry.header.attr >>> 16) & 0o170000;
                if (unixMode === 0o120000) throw new Error(`Refusing symlink entry: ${entry.entryName}`);
                total += Math.max(0, Number(entry.header.size || 0));
                if (total > MAX_DECOMPRESS_BYTES) throw new Error('Archive exceeds 4 GB safety limit.');
                resolveServerPath(root, path.posix.join(base, entry.entryName), false);
            }
            zip.extractAllTo(baseReal, true);
        } else {
            let total = 0;
            let count = 0;
            await tar.x({
                file: archivePath,
                cwd: baseReal,
                preservePaths: false,
                filter: (entryPath, entry) => {
                    count += 1;
                    if (count > MAX_DECOMPRESS_ENTRIES) throw new Error('Archive exceeds entry limit.');
                    const t = (entry as { type?: string; size?: number })?.type;
                    if (t === 'SymbolicLink' || t === 'Link') return false;
                    total += Math.max(0, Number((entry as { size?: number })?.size || 0));
                    if (total > MAX_DECOMPRESS_BYTES) throw new Error('Archive exceeds 4 GB safety limit.');
                    return !entryPath.includes('..') && !path.isAbsolute(entryPath);
                },
            });
        }
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/files/pull', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const root = getServerDir(uuid);
        const url = String(req.body?.url || '').trim();
        const directory = normalizePosixPath(String(req.body?.directory || '/'));
        const parsed = new URL(url);
        const filename = path.posix.basename(String(req.body?.filename || path.posix.basename(parsed.pathname) || 'downloaded-file'));
        const dest = resolveServerPath(root, path.posix.join(directory, filename), false);
        const { buffer } = await safeFetchBuffer(url, { maxBytes: 512 * 1024 * 1024, timeoutMs: 120_000 });
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.writeFile(dest, buffer);
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(400).json({ error: (err as Error).message });
    }
});

// ==================== REMOTE BACKUPS ====================

app.post('/agent/servers/:uuid/backups', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const backupUuid = sanitizeUuid(req.body?.backupUuid || crypto.randomUUID());
        const serverDir = getServerDir(uuid);
        const archivePath = path.join(getBackupDir(uuid), `${backupUuid}.tar.gz`);
        const ignored = String(req.body?.ignoredFiles || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#'));

        const entries = (await fs.promises.readdir(serverDir)).filter((entry) => {
            if (entry === '.astro.pid') return false;
            return !ignored.some((p) => {
                const c = p.replace(/^\/+|\/+$/g, '');
                return entry === c || (c.endsWith('*') && entry.startsWith(c.slice(0, -1)));
            });
        });

        await tar.c({ gzip: true, file: archivePath, cwd: serverDir }, entries.length > 0 ? entries : ['.']);
        const st = await fs.promises.stat(archivePath);
        const hash = crypto.createHash('sha1');
        await new Promise<void>((resolve, reject) => {
            const stream = fs.createReadStream(archivePath);
            stream.on('data', (chunk) => hash.update(chunk));
            stream.on('error', reject);
            stream.on('end', resolve);
        });
        res.json({ ok: true, uuid: backupUuid, checksum: `sha1:${hash.digest('hex')}`, bytes: st.size });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/backups/:backupUuid/restore', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const backupUuid = sanitizeUuid(req.params.backupUuid);
        const archivePath = path.join(getBackupDir(uuid), `${backupUuid}.tar.gz`);
        if (!fs.existsSync(archivePath)) {
            res.status(404).json({ error: 'Backup archive does not exist on remote node.' });
            return;
        }
        await stopServerGracefully(uuid, true);
        const serverDir = getServerDir(uuid);
        if (req.body?.truncate) {
            for (const entry of await fs.promises.readdir(serverDir)) {
                await fs.promises.rm(path.join(serverDir, entry), { recursive: true, force: true });
            }
        }
        await tar.x({
            file: archivePath,
            cwd: serverDir,
            preservePaths: false,
            filter: (entryPath, entry) => {
                const t = (entry as { type?: string })?.type;
                if (t === 'SymbolicLink' || t === 'Link') return false;
                return !entryPath.includes('..') && !path.isAbsolute(entryPath);
            },
        });
        invalidateDiskCache(uuid);
        res.status(204).end();
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.get('/agent/servers/:uuid/backups/:backupUuid/download', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const backupUuid = sanitizeUuid(req.params.backupUuid);
        const archivePath = path.join(getBackupDir(uuid), `${backupUuid}.tar.gz`);
        if (!fs.existsSync(archivePath)) {
            res.status(404).json({ error: 'Backup archive not found.' });
            return;
        }
        const st = await fs.promises.stat(archivePath);
        if (st.size > 45 * 1024 * 1024) {
            res.status(413).json({ error: 'Backup exceeds 45 MB tunnel download limit; retrieve via SFTP/SCP from node.' });
            return;
        }
        const buf = await fs.promises.readFile(archivePath);
        res.json({ filename: `${backupUuid}.tar.gz`, size: buf.length, base64: buf.toString('base64') });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.delete('/agent/servers/:uuid/backups/:backupUuid', async (req: Request, res: Response) => {
    try {
        const uuid = sanitizeUuid(req.params.uuid);
        const backupUuid = sanitizeUuid(req.params.backupUuid);
        await fs.promises.rm(path.join(getBackupDir(uuid), `${backupUuid}.tar.gz`), { force: true });
        res.status(204).end();
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

// Global Express 4 error middleware so async route rejections return JSON instead of hanging tunnel calls
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const status = Number(err?.status || err?.statusCode || 500);
    const message = status >= 400 && status < 500 ? err?.message || 'Bad request.' : 'Internal remote node error.';
    if (status >= 500) {
        console.error('[astro-node] Unhandled route error:', err?.stack || err);
    }
    res.status(status).json({ error: message });
});

// ==================== HTTP & DIRECT WS SERVER ====================

const httpServer = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

httpServer.on('upgrade', (req, socket, head) => {
    try {
        const url = new URL(req.url || '/', 'http://localhost');
        const m = url.pathname.match(/^\/agent\/ws\/servers\/([a-zA-Z0-9-]+)\/?$/);
        const authHeader = String(req.headers.authorization || '');
        const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const queryToken = url.searchParams.get('token') || '';
        const token = headerToken || queryToken;
        if (!m || !token || !safeEqual(token, EXPECTED_AUTH)) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
            const uuid = m[1];
            const managed = getManaged(uuid);
            const send = (ev: string, data?: string) => {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ event: ev, args: data !== undefined ? [data] : [] }));
                }
            };
            managed.subscribers.add(send);
            send('status', managed.state);
            for (const l of managed.logs.slice(-250)) send('console output', l);
            ws.on('message', (raw) => {
                try {
                    const msg = JSON.parse(raw.toString());
                    if (msg.event === 'send command' && managed.proc?.stdin?.writable) {
                        managed.proc.stdin.write(String(msg.args?.[0] || '') + '\n');
                    }
                } catch {}
            });
            ws.on('close', () => managed.subscribers.delete(send));
        });
    } catch {
        socket.destroy();
    }
});

// ==================== SYSTEM HEARTBEAT & REVERSE WS TUNNEL ====================

function collectSystemInfo() {
    const load = os.loadavg();
    return {
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.arch()}`,
        cpus: os.cpus().length,
        loadAvg1m: Math.round((load[0] || 0) * 100) / 100,
        totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
        freeMemMb: Math.round(os.freemem() / 1024 / 1024),
        uptimeSec: Math.round(os.uptime()),
        activeServers: Array.from(servers.values()).filter((s) => s.state === 'running' || s.state === 'starting').length,
    };
}

async function sendHeartbeat(): Promise<void> {
    if (!PANEL_URL) return;
    try {
        await fetch(`${PANEL_URL}/api/node-agent/heartbeat`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${EXPECTED_AUTH}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                version: AGENT_VERSION,
                systemInfo: collectSystemInfo(),
            }),
            signal: AbortSignal.timeout(8000),
        });
    } catch {
        // Tunnel handles connectivity even if HTTP heartbeat hits transient network blip
    }
}

let tunnelReconnectAttempt = 0;
let activeTunnelWs: WebSocket | null = null;
let shuttingDown = false;

function startReverseTunnel(): void {
    if (!PANEL_URL || shuttingDown) return;
    const wsBase = PANEL_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const url = `${wsBase}/ws/node-agent`;

    const ws = new WebSocket(url, {
        maxPayload: 64 * 1024 * 1024,
        handshakeTimeout: 10_000,
        headers: {
            Authorization: `Bearer ${EXPECTED_AUTH}`,
        },
    });
    activeTunnelWs = ws;
    const tunnelSubs = new Map<string, (ev: string, data?: string) => void>();
    const localTcpProxyMap = new Map<string, net.Socket>();

    let hbTimer: NodeJS.Timeout | null = null;
    let isAlive = true;

    ws.on('pong', () => {
        isAlive = true;
    });

    ws.on('open', () => {
        tunnelReconnectAttempt = 0;
        isAlive = true;
        lastPushedEndpoint.clear();
        console.log(`[astro-node] Reverse WebSocket tunnel CONNECTED to ${PANEL_URL} (works behind NAT/firewalls!)`);
        try {
            ws.send(JSON.stringify({ type: 'heartbeat', agentVersion: AGENT_VERSION, system: collectSystemInfo() }));
        } catch {}
        // Sync active Bore.pub direct TCP endpoints for folders on this node on reconnect (Minekube removed)
        try {
            for (const entry of fs.readdirSync(SERVERS_DIR, { withFileTypes: true })) {
                if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith('.')) continue;
                const hints = getLiveServerNetworkHints(entry.name, path.join(SERVERS_DIR, entry.name));
                if (hints.bore_endpoint) {
                    pushTunnelNetworkHint(entry.name, null, hints.bore_endpoint);
                }
            }
        } catch {}
        hbTimer = setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!isAlive) {
                console.warn('[astro-node] Reverse WS tunnel heartbeat timeout (stale socket) — forcing reconnect...');
                try { ws.terminate(); } catch {}
                return;
            }
            isAlive = false;
            try {
                ws.ping();
                ws.send(JSON.stringify({ type: 'heartbeat', agentVersion: AGENT_VERSION, system: collectSystemInfo() }));
            } catch {}
        }, 20_000);
    });

    ws.on('message', async (raw) => {
        let msg: any;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        if (msg.type === 'rpc' && msg.id && typeof msg.path === 'string') {
            // Security: ONLY allow RPC dispatch to `/agent/` paths on local loopback
            if (!msg.path.startsWith('/agent/')) {
                ws.send(JSON.stringify({ type: 'rpc_res', id: msg.id, status: 403, body: { error: 'Forbidden RPC path' } }));
                return;
            }
            try {
                const headers: Record<string, string> = { Authorization: `Bearer ${EXPECTED_AUTH}` };
                const method = String(msg.method || 'GET').toUpperCase();
                const init: RequestInit = { method, headers, signal: AbortSignal.timeout(120_000) };
                if (msg.body !== undefined && method !== 'GET' && method !== 'HEAD') {
                    if (typeof msg.body === 'string') {
                        headers['Content-Type'] = 'text/plain; charset=utf-8';
                        init.body = msg.body;
                    } else {
                        headers['Content-Type'] = 'application/json';
                        init.body = JSON.stringify(msg.body);
                    }
                }
                const r = await fetch(`http://127.0.0.1:${NODE_PORT}${msg.path}`, init);
                const ct = r.headers.get('content-type') || '';
                const body = r.status === 204 ? null : ct.includes('application/json') ? await r.json() : await r.text();
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'rpc_res', id: msg.id, status: r.status, body }));
                }
            } catch (err) {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'rpc_res', id: msg.id, status: 500, body: { error: (err as Error).message } }));
                }
            }
        } else if (msg.type === 'ws_sub' && msg.uuid) {
            try {
                const uuid = sanitizeUuid(msg.uuid);
                const managed = getManaged(uuid);
                if (!tunnelSubs.has(uuid)) {
                    const fn = (ev: string, data?: string) => {
                        if (ws.readyState === WebSocket.OPEN) {
                            try {
                                ws.send(JSON.stringify({ type: 'ws_event', uuid, event: ev, data }));
                            } catch {}
                        }
                    };
                    tunnelSubs.set(uuid, fn);
                    managed.subscribers.add(fn);
                }
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'ws_event', uuid, event: 'status', data: managed.state }));
                    for (const l of managed.logs.slice(-250)) {
                        ws.send(JSON.stringify({ type: 'ws_event', uuid, event: 'console output', data: l }));
                    }
                }
            } catch {
                // ignore invalid uuid
            }
        } else if (msg.type === 'ws_unsub' && msg.uuid) {
            const uuid = String(msg.uuid);
            const fn = tunnelSubs.get(uuid);
            if (fn) {
                servers.get(uuid)?.subscribers.delete(fn);
                tunnelSubs.delete(uuid);
            }
        } else if (msg.type === 'ws_cmd' && msg.uuid) {
            const managed = servers.get(String(msg.uuid));
            if (managed?.proc?.stdin?.writable) {
                managed.proc.stdin.write(String(msg.command || '') + '\n');
            }
        } else if (msg.type === 'tcp_open' && msg.sid) {
            // Multiplexed Minecraft TCP proxy from Panel's hostname router -> local 127.0.0.1:<port>
            const sid = String(msg.sid);
            const targetPort = Number(msg.port);
            if (!isValidServerPort(targetPort) || targetPort === NODE_PORT || localTcpProxyMap.size >= 64) {
                try {
                    ws.send(JSON.stringify({ type: 'tcp_opened', sid, ok: false, error: 'Port unavailable or stream limit reached' }));
                } catch {}
                return;
            }
            const sock = net.connect({ host: '127.0.0.1', port: targetPort });
            sock.setNoDelay(true);
            localTcpProxyMap.set(sid, sock);
            let opened = false;
            sock.once('connect', () => {
                opened = true;
                if (typeof msg.b64 === 'string' && msg.b64.length > 0) {
                    try { sock.write(Buffer.from(msg.b64, 'base64')); } catch {}
                }
                if (ws.readyState === WebSocket.OPEN) {
                    try { ws.send(JSON.stringify({ type: 'tcp_opened', sid, ok: true })); } catch {}
                }
            });
            sock.on('data', (chunk: Buffer) => {
                if (ws.readyState === WebSocket.OPEN) {
                    try { ws.send(JSON.stringify({ type: 'tcp_data', sid, b64: chunk.toString('base64') })); } catch {}
                }
            });
            const closeSock = (errMsg?: string) => {
                if (!localTcpProxyMap.has(sid)) return;
                localTcpProxyMap.delete(sid);
                try { sock.destroy(); } catch {}
                if (ws.readyState === WebSocket.OPEN) {
                    try {
                        ws.send(
                            JSON.stringify(
                                !opened
                                    ? { type: 'tcp_opened', sid, ok: false, error: errMsg || 'Server is offline' }
                                    : { type: 'tcp_close', sid }
                            )
                        );
                    } catch {}
                }
            };
            sock.once('error', (e) => closeSock(e.message));
            sock.once('close', () => closeSock());
        } else if (msg.type === 'tcp_data' && msg.sid && typeof msg.b64 === 'string') {
            const sock = localTcpProxyMap.get(String(msg.sid));
            if (sock && !sock.destroyed) {
                try { sock.write(Buffer.from(msg.b64, 'base64')); } catch {}
            }
        } else if (msg.type === 'tcp_close' && msg.sid) {
            const sid = String(msg.sid);
            const sock = localTcpProxyMap.get(sid);
            if (sock) {
                localTcpProxyMap.delete(sid);
                try { sock.end(); } catch {}
            }
        }
    });

    let reconnecting = false;
    const cleanupAndRetry = () => {
        if (reconnecting) return;
        reconnecting = true;
        if (hbTimer) {
            clearInterval(hbTimer);
            hbTimer = null;
        }
        for (const [sid, sock] of localTcpProxyMap.entries()) {
            try { sock.destroy(); } catch {}
            localTcpProxyMap.delete(sid);
        }
        for (const [uuid, fn] of tunnelSubs.entries()) {
            servers.get(uuid)?.subscribers.delete(fn);
        }
        tunnelSubs.clear();
        if (activeTunnelWs === ws) activeTunnelWs = null;
        if (shuttingDown) return;
        tunnelReconnectAttempt += 1;
        const delayMs = Math.min(15_000, 1000 * Math.pow(1.6, Math.min(tunnelReconnectAttempt, 6)));
        console.log(`[astro-node] Reverse tunnel closed; reconnecting in ${Math.round(delayMs / 1000)}s...`);
        setTimeout(startReverseTunnel, delayMs);
    };

    ws.on('close', cleanupAndRetry);
    ws.on('error', (err) => {
        console.warn(`[astro-node] Reverse tunnel error: ${err.message}`);
        cleanupAndRetry();
    });
}

// Background CPU sampler (every 3s) so Dashboard & Console always see real CPU % immediately
setInterval(() => {
    for (const [uuid, m] of servers.entries()) {
        const pid = m.proc?.pid || (m.state !== 'offline' ? detectOrphanPid(uuid) : null);
        if (pid) {
            readProcCpuPercent(m, pid);
        }
    }
}, 3000).unref?.();

// Re-hydrate any already-running Minecraft servers on startup (survives agent restarts!)
try {
    for (const entry of fs.readdirSync(SERVERS_DIR)) {
        const pid = detectOrphanPid(entry);
        if (pid) {
            getManaged(entry);
            console.log(`[astro-node] Re-attached status tracking for running server ${entry} (PID ${pid})`);
        }
    }
} catch {
    // ignore
}

httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`[astro-node] ERROR: Port ${NODE_PORT} is already in use (another astro-node instance is already running!).`);
        console.error(`[astro-node] Fix: Run "pm2 restart astro-node" OR "fuser -k ${NODE_PORT}/tcp" first.`);
        process.exit(1);
    }
    console.error('[astro-node] HTTP server error:', err);
});

httpServer.listen(NODE_PORT, NODE_HOST, () => {
    console.log(`[astro-node] Astro Cloud v${AGENT_VERSION} listening on http://${NODE_HOST}:${NODE_PORT}`);
    console.log(`[astro-node] Servers directory: ${SERVERS_DIR}`);
    console.log(`[astro-node] Backups directory: ${BACKUPS_DIR}`);
    if (fs.existsSync(NODE_ENV_FILE)) {
        console.log(`[astro-node] Loaded persistent credentials from .env.node`);
    }
    if (PANEL_URL) {
        console.log(`[astro-node] Connecting to Panel: ${PANEL_URL}`);
        void sendHeartbeat();
        setInterval(() => void sendHeartbeat(), 20_000);
        startReverseTunnel();
    } else {
        console.warn('[astro-node] WARN: PANEL_URL is empty! Run the Connect command from Admin -> Nodes to write .env.node.');
    }

    // Standalone self-healing boot auto-restart: restores previously running servers even if Panel VPS is temporarily down!
    if (SELF_HEAL_SERVERS) {
        const healTimer = setTimeout(() => {
            void (async () => {
                const desired = readNodeDesiredState();
                const entries = Object.entries(desired);
                if (entries.length === 0) return;
                console.log(`[astro-node] Self-heal check: ${entries.length} server(s) marked running before reboot/crash.`);
                for (let i = 0; i < entries.length; i++) {
                    const [uuid, entry] = entries[i];
                    if (shuttingDown) break;
                    try {
                        sanitizeUuid(uuid);
                    } catch {
                        continue;
                    }
                    const dir = getServerDir(uuid);
                    if (!fs.existsSync(dir)) continue;
                    const m = servers.get(uuid);
                    const pid = m?.proc?.pid || detectOrphanPid(uuid);
                    if (pid || m?.state === 'running' || m?.state === 'starting' || startingLocks.has(uuid)) {
                        continue;
                    }
                    console.log(`[astro-node] Self-heal auto-starting server ${uuid}...`);
                    void startServerProcess(uuid, entry.meta || {}).catch((err) => {
                        console.warn(`[astro-node] Self-heal start error for ${uuid}:`, (err as Error).message);
                    });
                    if (i < entries.length - 1) {
                        await new Promise((r) => setTimeout(r, SELF_HEAL_DELAY_SEC * 1000));
                    }
                }
            })();
        }, 8000);
        healTimer.unref?.();
    }
});

async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[astro-node] Received ${signal}, shutting down cleanly...`);
    try { activeTunnelWs?.close(); } catch {}
    stopAllTunnels();
    if (!DETACH_ON_SHUTDOWN) {
        const runningUuids = Array.from(servers.values())
            .filter((s) => s.proc)
            .map((s) => s.uuid);
        if (runningUuids.length > 0) {
            console.log(`[astro-node] Saving & stopping ${runningUuids.length} running server(s)...`);
            await Promise.allSettled(runningUuids.map((u) => stopServerGracefully(u, false)));
        }
    } else {
        console.log('[astro-node] DETACH_SERVERS_ON_SHUTDOWN=true — leaving running Minecraft servers alive.');
    }
    for (const m of servers.values()) flushLogBatch(m);
    httpServer.close();
    process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
    console.error('[astro-node] Uncaught exception (kept alive):', err?.stack || err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[astro-node] Unhandled rejection (kept alive):', reason);
});
