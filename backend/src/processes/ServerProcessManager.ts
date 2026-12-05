import { ChildProcess, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config/index';
import { db } from '../database/connection';
import { ensureJavaRuntime } from '../minecraft/java';
import {
    bootSavedCfTunnel,
    ingestMinekubeLogLine,
    startCrackedBoreTunnel,
    stopCrackedBoreTunnel,
} from '../minecraft/minekub';
import { playerManager } from '../minecraft/playerManager';
import { installMinecraftServer, SupportedSoftware, writeEulaFile, writeServerProperties } from '../minecraft/software';
import { getPanelBrand } from '../utils/branding';
import { logger } from '../utils/logger';
import { buildSafeServerJavaArgs, detectHostMemoryLimitMb, protectHostFromChildProcess, tuneLowCpuPaperSpark } from '../utils/startup';

export type ServerPowerState = 'offline' | 'starting' | 'running' | 'stopping';

export interface ServerStats {
    memory_bytes: number;
    memory_limit_bytes: number;
    cpu_absolute: number;
    network: { rx_bytes: number; tx_bytes: number };
    uptime: number;
    state: ServerPowerState;
    disk_bytes: number;
}

interface ManagedServer {
    uuid: string;
    serverId: number;
    process: ChildProcess | null;
    state: ServerPowerState;
    startedAt: number | null;
    logs: string[];
    stopRequested: boolean;
    stopTimer: NodeJS.Timeout | null;
    restartTimestamps: number[];
    lastCpuTicks: number | null;
    lastSampleAt: number | null;
    diskSizeUpdatedAt: number;
    diskSizePromise: Promise<number> | null;
    pendingFileLogs: string[];
    logFlushTimer: NodeJS.Timeout | null;
    stats: ServerStats;
}

type WsListener = (event: string, data: string) => void;

const MAX_LOG_BUFFER = 500;
const DISK_CACHE_TTL_MS = 20_000;
const LOG_FLUSH_INTERVAL_MS = 100;
const LOG_FLUSH_BATCH_SIZE = 64;

export const ASTRO_TERMINAL_PRELUDE = '\u001b[1m\u001b[32mcontainer@astro-cloud~ \u001b[0m';
export const JTG_TERMINAL_PRELUDE = ASTRO_TERMINAL_PRELUDE;

function readLogTailLines(logFile: string, maxBytes = 64 * 1024, maxLines = 400): string[] {
    try {
        if (!fs.existsSync(logFile)) return [];
        const st = fs.statSync(logFile);
        if (st.size === 0) return [];
        const start = Math.max(0, st.size - maxBytes);
        const len = st.size - start;
        const fd = fs.openSync(logFile, 'r');
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        fs.closeSync(fd);
        return buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-maxLines);
    } catch {
        return [];
    }
}

export function formatJtgConsoleLine(message: string): string {
    return `${JTG_TERMINAL_PRELUDE}${message}\u001b[0m`;
}

export async function computeDirectorySizeAsync(dirPath: string): Promise<number> {
    try {
        await fs.promises.access(dirPath);
    } catch {
        return 0;
    }

    let total = 0;
    const visitedDirs = new Set<string>();
    try {
        visitedDirs.add(await fs.promises.realpath(dirPath));
    } catch {
        visitedDirs.add(path.resolve(dirPath));
    }
    const stack: string[] = [dirPath];

    while (stack.length > 0) {
        const current = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
            continue;
        }

        const filePaths: string[] = [];
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
            } else if (entry.isFile()) {
                filePaths.push(full);
            } else if (entry.isSymbolicLink()) {
                try {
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
                } catch {
                    // Broken symlink — skip cleanly
                }
            }
        }

        for (let i = 0; i < filePaths.length; i += 64) {
            const batch = filePaths.slice(i, i + 64);
            const sizes = await Promise.all(
                batch.map(async (filePath) => {
                    try {
                        const st = await fs.promises.stat(filePath);
                        return st.size;
                    } catch {
                        return 0;
                    }
                })
            );
            for (const sz of sizes) {
                total += sz;
            }
        }
    }

    return total;
}

async function readProcessMemoryAndCpuAsync(pid: number): Promise<{ rssBytes: number; cpuTicks: number } | null> {
    try {
        const [statusStr, statStr] = await Promise.all([
            fs.promises.readFile(`/proc/${pid}/status`, 'utf8'),
            fs.promises.readFile(`/proc/${pid}/stat`, 'utf8'),
        ]);
        const vmRssMatch = statusStr.match(/VmRSS:\s+(\d+)\s+kB/);
        const rssBytes = vmRssMatch ? Number(vmRssMatch[1]) * 1024 : 0;

        const rparen = statStr.lastIndexOf(')');
        const fields = statStr.slice(rparen + 2).split(/\s+/);
        const utime = Number(fields[11] || 0);
        const stime = Number(fields[12] || 0);
        return { rssBytes, cpuTicks: utime + stime };
    } catch {
        return null;
    }
}

async function readHostNetworkBytesAsync(): Promise<{ rx: number; tx: number }> {
    try {
        const netDev = await fs.promises.readFile('/proc/net/dev', 'utf8');
        let rx = 0;
        let tx = 0;
        for (const line of netDev.split('\n').slice(2)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('lo:')) continue;
            const parts = trimmed.split(/[:\s]+/).filter(Boolean);
            if (parts.length >= 10) {
                rx += Number(parts[1] || 0);
                tx += Number(parts[9] || 0);
            }
        }
        return { rx, tx };
    } catch {
        return { rx: 0, tx: 0 };
    }
}

class ServerProcessManager {
    private servers = new Map<string, ManagedServer>();
    private listeners = new Map<string, Set<WsListener>>();
    private monitorInterval: NodeJS.Timeout | null = null;
    private isSampling = false;

    startMonitor(): void {
        if (this.monitorInterval) return;
        this.monitorInterval = setInterval(() => {
            this.sampleAllServers().catch((err) => logger.error('Monitor sample error', { err: String(err) }));
        }, 2000);
    }

    stopMonitor(): void {
        if (this.monitorInterval) {
            clearInterval(this.monitorInterval);
            this.monitorInterval = null;
        }
    }

    getServerDir(uuid: string): string {
        const dir = path.join(config.paths.serversDir, uuid);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    }

    private refreshDiskSize(managed: ManagedServer): Promise<number> {
        if (managed.diskSizePromise) return managed.diskSizePromise;
        const dirPath = this.getServerDir(managed.uuid);
        managed.diskSizePromise = computeDirectorySizeAsync(dirPath)
            .then((size) => {
                managed.stats.disk_bytes = size;
                managed.diskSizeUpdatedAt = Date.now();
                return size;
            })
            .catch(() => managed.stats.disk_bytes)
            .finally(() => {
                managed.diskSizePromise = null;
            });
        return managed.diskSizePromise;
    }

    invalidateDiskCache(uuid: string): void {
        const managed = this.servers.get(uuid);
        if (managed) {
            managed.diskSizeUpdatedAt = 0;
        }
    }

    private getOrCreateManaged(serverId: number, uuid: string, memoryMb: number): ManagedServer {
        let managed = this.servers.get(uuid);
        if (!managed) {
            const logFile = path.join(config.paths.logsDir, `server-${uuid}.log`);
            const initialLogs = readLogTailLines(logFile, 64 * 1024, MAX_LOG_BUFFER);
            managed = {
                uuid,
                serverId,
                process: null,
                state: 'offline',
                startedAt: null,
                logs: initialLogs,
                stopRequested: false,
                stopTimer: null,
                restartTimestamps: [],
                lastCpuTicks: null,
                lastSampleAt: null,
                diskSizeUpdatedAt: 0,
                diskSizePromise: null,
                pendingFileLogs: [],
                logFlushTimer: null,
                stats: {
                    memory_bytes: 0,
                    memory_limit_bytes: memoryMb * 1024 * 1024,
                    cpu_absolute: 0,
                    network: { rx_bytes: 0, tx_bytes: 0 },
                    uptime: 0,
                    state: 'offline',
                    disk_bytes: 0,
                },
            };
            this.servers.set(uuid, managed);
            void this.refreshDiskSize(managed);
        }
        managed.stats.memory_limit_bytes = Math.max(0, Number(memoryMb || 0)) * 1024 * 1024;
        return managed;
    }

    subscribe(uuid: string, listener: WsListener): () => void {
        if (!this.listeners.has(uuid)) {
            this.listeners.set(uuid, new Set());
        }
        this.listeners.get(uuid)!.add(listener);
        return () => {
            const set = this.listeners.get(uuid);
            if (set) {
                set.delete(listener);
                if (set.size === 0) this.listeners.delete(uuid);
            }
        };
    }

    emit(uuid: string, event: string, data: string): void {
        const set = this.listeners.get(uuid);
        if (!set) return;
        for (const cb of set) {
            try {
                cb(event, data);
            } catch {
                // ignore listener failure
            }
        }
    }

    private async flushLogFile(managed: ManagedServer): Promise<void> {
        if (managed.logFlushTimer) {
            clearTimeout(managed.logFlushTimer);
            managed.logFlushTimer = null;
        }
        if (managed.pendingFileLogs.length === 0) return;
        const payload = managed.pendingFileLogs.join('');
        managed.pendingFileLogs.length = 0;
        try {
            const logPath = path.join(config.paths.logsDir, `server-${managed.uuid}.log`);
            const st = await fs.promises.stat(logPath).catch(() => null);
            if (st && st.size > 10 * 1024 * 1024) {
                const rotated = `${logPath}.1`;
                await fs.promises.rm(rotated, { force: true }).catch(() => {});
                await fs.promises.rename(logPath, rotated).catch(() => {});
            }
            await fs.promises.appendFile(logPath, payload);
        } catch {
            // ignore
        }
    }

    private appendLog(uuid: string, managed: ManagedServer, line: string, wsEvent = 'console output'): void {
        const clean = line.replace(/\r?\n$/, '');
        managed.logs.push(clean);
        if (managed.logs.length > MAX_LOG_BUFFER) {
            managed.logs.shift();
        }
        managed.pendingFileLogs.push(clean + '\n');
        if (managed.pendingFileLogs.length >= LOG_FLUSH_BATCH_SIZE) {
            void this.flushLogFile(managed);
        } else if (!managed.logFlushTimer) {
            managed.logFlushTimer = setTimeout(() => {
                void this.flushLogFile(managed);
            }, LOG_FLUSH_INTERVAL_MS);
        }
        this.emit(uuid, wsEvent, clean);
    }

    getLogs(uuid: string): string[] {
        return this.servers.get(uuid)?.logs || [];
    }

    async getStats(serverId: number, uuid: string, memoryMb: number): Promise<ServerStats> {
        const managed = this.getOrCreateManaged(serverId, uuid, memoryMb);
        if (managed.diskSizeUpdatedAt === 0) {
            await this.refreshDiskSize(managed);
        } else if (Date.now() - managed.diskSizeUpdatedAt > DISK_CACHE_TTL_MS) {
            void this.refreshDiskSize(managed);
        }
        const currentState = managed.state === 'offline' && this.isExternalServerRunning(uuid) ? 'running' : managed.state;
        managed.stats.uptime = managed.startedAt ? Date.now() - managed.startedAt : 0;
        managed.stats.state = currentState;
        return { ...managed.stats };
    }

    private getExternalServerPid(uuid: string): number | null {
        if (process.platform === 'win32') return null;
        const pidFile = path.join(config.paths.serversDir, uuid, '.astro.pid');
        try {
            if (!fs.existsSync(pidFile)) return null;
            const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
            if (!pid || !Number.isInteger(pid) || pid <= 1) return null;
            process.kill(pid, 0);
            // Verify PID belongs to this server (guards against Linux PID reuse)
            if (process.platform === 'linux') {
                try {
                    const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
                    if (cwd.includes(uuid)) return pid;
                } catch {}
                try {
                    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
                    if (!/java|minecraft|paper|purpur|fabric|forge|velocity|bungee/i.test(cmdline)) {
                        fs.rmSync(pidFile, { force: true });
                        return null;
                    }
                } catch {
                    return null;
                }
            }
            return pid;
        } catch {
            try { fs.rmSync(pidFile, { force: true }); } catch {}
            return null;
        }
    }

    private isExternalServerRunning(uuid: string): boolean {
        return this.getExternalServerPid(uuid) !== null;
    }

    getState(uuid: string): ServerPowerState {
        const st = this.servers.get(uuid)?.state;
        if (st && st !== 'offline') return st;
        if (this.isExternalServerRunning(uuid)) return 'running';
        return 'offline';
    }

    private async loadServerContext(serverId: number) {
        const server = await db.queryOne<any>(
            `SELECT s.*,
                    COALESCE(e.software_type, 'paper') AS software_type,
                    COALESCE(e.config_stop, 'stop') AS config_stop,
                    COALESCE(e.config_startup, '{}') AS config_startup,
                    a.port AS primary_port,
                    a.ip AS primary_ip
             FROM servers s
             LEFT JOIN eggs e ON e.id = s.egg_id
             LEFT JOIN allocations a ON a.id = s.allocation_id
             WHERE s.id = ?`,
            [serverId]
        );
        if (!server) throw new Error('Server not found');
        const vars = await db.query<{ env_variable: string; variable_value: string }>(
            `SELECT ev.env_variable, COALESCE(sv.variable_value, ev.default_value) AS variable_value
             FROM egg_variables ev
             LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
             WHERE ev.egg_id = ?`,
            [serverId, server.egg_id]
        );
        const envMap: Record<string, string> = {};
        for (const v of vars) {
            envMap[v.env_variable] = v.variable_value;
        }
        return { server, envMap };
    }

    async installServer(serverId: number): Promise<void> {
        const { server, envMap } = await this.loadServerContext(serverId);
        const managed = this.getOrCreateManaged(server.id, server.uuid, server.memory);
        const serverDir = this.getServerDir(server.uuid);

        await db.execute("UPDATE servers SET status = 'installing' WHERE id = ?", [server.id]);
        this.emit(server.uuid, 'install started', '');

        try {
            const software = (server.software_type || 'paper') as SupportedSoftware;
            const mcVersion = envMap.MINECRAFT_VERSION || 'latest';
            const jarFile = envMap.SERVER_JARFILE || 'server.jar';

            const { installedMcVersion } = await installMinecraftServer({
                serverDir,
                software,
                mcVersion,
                jarFile,
                buildNumber: envMap.BUILD_NUMBER,
                loaderVersion: envMap.LOADER_VERSION,
                forgeVersion: envMap.FORGE_VERSION,
                neoforgeVersion: envMap.NEOFORGE_VERSION,
                serverPort: server.primary_port || 25565,
                serverName: server.name,
                acceptEula: true,
                onLog: (line) => this.appendLog(server.uuid, managed, line, 'install output'),
            });

            try {
                fs.writeFileSync(path.join(serverDir, '.mc-version'), installedMcVersion + '\n');
            } catch {
                // ignore
            }

            await db.execute('UPDATE servers SET status = NULL, installed_at = CURRENT_TIMESTAMP WHERE id = ?', [
                server.id,
            ]);
            this.emit(server.uuid, 'install completed', '');
        } catch (err) {
            const msg = `Installation failed: ${(err as Error).message}`;
            this.appendLog(server.uuid, managed, msg, 'daemon error');
            await db.execute('UPDATE servers SET status = NULL WHERE id = ?', [server.id]);
            this.emit(server.uuid, 'install completed', '');
            throw err;
        }
    }

    async handlePowerAction(serverId: number, signal: 'start' | 'stop' | 'restart' | 'kill'): Promise<void> {
        const { server } = await this.loadServerContext(serverId);
        if (server.status === 'suspended') {
            throw new Error('Server is suspended');
        }
        if (server.status === 'installing') {
            throw new Error('Server is currently installing');
        }

        switch (signal) {
            case 'start':
                await this.startServer(serverId);
                break;
            case 'stop':
                await this.stopServer(serverId, false);
                break;
            case 'kill':
                await this.stopServer(serverId, true);
                break;
            case 'restart':
                await this.stopServer(serverId, false);
                await this.waitForOffline(server.uuid, 16000);
                await this.startServer(serverId);
                break;
        }
    }

    private async waitForOffline(uuid: string, timeoutMs: number): Promise<void> {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            if (this.getState(uuid) === 'offline') return;
            await new Promise((r) => setTimeout(r, 250));
        }
    }

    private markServerRunning(uuid: string, managed: ManagedServer): void {
        if (managed.state !== 'starting') return;
        managed.state = 'running';
        this.emit(uuid, 'status', 'running');
        this.appendLog(
            uuid,
            managed,
            formatJtgConsoleLine('Server marked as running!'),
            'console output'
        );
    }

    private startingLocks = new Set<number>();

    async startServer(serverId: number): Promise<void> {
        if (this.startingLocks.has(serverId)) {
            return;
        }
        this.startingLocks.add(serverId);
        try {
            await this.doStartServer(serverId);
        } finally {
            this.startingLocks.delete(serverId);
        }
    }

    private async doStartServer(serverId: number): Promise<void> {
        const [{ server, envMap }, defaultJavaSetting] = await Promise.all([
            this.loadServerContext(serverId),
            db.queryOne<{ value: string }>(
                "SELECT value FROM settings WHERE `key` = 'settings:java:default_path'"
            ),
        ]);
        const managed = this.getOrCreateManaged(server.id, server.uuid, server.memory);
        if ((managed.process && managed.state !== 'offline') || this.isExternalServerRunning(server.uuid)) {
            this.emit(server.uuid, 'status', this.getState(server.uuid));
            return;
        }

        const serverDir = this.getServerDir(server.uuid);
        let mcVersion = envMap.MINECRAFT_VERSION || 'latest';
        if (mcVersion === 'latest' && fs.existsSync(path.join(serverDir, '.mc-version'))) {
            const detected = fs.readFileSync(path.join(serverDir, '.mc-version'), 'utf8').trim();
            if (detected) mcVersion = detected;
        }
        const jarFile = envMap.SERVER_JARFILE || 'server.jar';

        const javaCheck = await ensureJavaRuntime(
            {
                requestedImage: server.image,
                mcVersion,
                overridePath: server.java_path || undefined,
                defaultPath: defaultJavaSetting?.value || config.defaultJavaPath || undefined,
            },
            (msg) => this.appendLog(server.uuid, managed, msg, 'daemon message')
        );

        if (!javaCheck.runtime || !javaCheck.compatible) {
            const errMsg = javaCheck.reason || `Compatible Java (${javaCheck.requiredMajor}+) is required.`;
            this.appendLog(server.uuid, managed, errMsg, 'daemon error');
            throw new Error(errMsg);
        }

        // Ensure server.properties & eula.txt match allocation & EULA
        writeServerProperties(serverDir, server.primary_port || 25565, server.name);
        if (!fs.existsSync(path.join(serverDir, 'eula.txt'))) {
            writeEulaFile(serverDir, true);
        }

        // Auto-install server software if JAR does not exist yet
        const jarPath = path.join(serverDir, jarFile);
        if (!jarFile.startsWith('@') && !fs.existsSync(jarPath)) {
            this.appendLog(
                server.uuid,
                managed,
                `Server JAR "${jarFile}" missing — running automatic ${server.software_type} installer...`,
                'daemon message'
            );
            await this.installServer(serverId);
        }

        // Reserve headroom for OS + Panel + Discord bot + cloudflared + JVM off-heap metaspace so starting a local server NEVER OOM-kills the panel!
        const physicalHostMb = detectHostMemoryLimitMb();
        const panelReserveMb = Math.max(512, Math.floor(physicalHostMb * 0.25));
        const panelSafeHostMb = Math.max(512, physicalHostMb - panelReserveMb);

        // Disable Paper's auto-start Spark background profiler on 1-2 vCPU / <=4GB VPSes to eliminate SparksFly 10s freeze warnings
        tuneLowCpuPaperSpark(serverDir, server.software_type || 'paper');

        // Build safe Java arguments without shell execution; cap heap safely and disable JLine/ANSI for piped stdin
        const jvmArgs = buildSafeServerJavaArgs(
            server.startup,
            {
                ...envMap,
                SERVER_MEMORY: server.memory,
                SERVER_IP: server.primary_ip || '0.0.0.0',
                SERVER_PORT: server.primary_port || 25565,
            },
            Number(server.memory || 0),
            { disableJline: true, hostMemoryMb: panelSafeHostMb }
        );

        managed.state = 'starting';
        managed.stopRequested = false;
        managed.startedAt = Date.now();
        this.emit(server.uuid, 'status', 'starting');

        // Auto-boot any saved Cloudflare Zero Trust tunnel for this server
        void bootSavedCfTunnel(server.uuid).catch(() => {});

        // If Offline/Cracked mode is enabled in server.properties, auto-start Direct TCP Tunnel (bore.pub)
        try {
            const propsPath = path.join(serverDir, 'server.properties');
            if (fs.existsSync(propsPath) && /^online-mode\s*=\s*false/mi.test(fs.readFileSync(propsPath, 'utf8'))) {
                const brand = await getPanelBrand();
                void startCrackedBoreTunnel(server.uuid, Number(server.primary_port || 25565))
                    .then((b) => {
                        if (b.endpoint) {
                            this.appendLog(
                                server.uuid,
                                managed,
                                `[${brand.name}] Cracked + Premium Direct IP ready: ${b.endpoint}`,
                                'daemon message'
                            );
                        }
                    })
                    .catch(() => {});
            }
        } catch {}

        // Free orphan processes holding this server's port so Address already in use never crashes startup
        const targetPort = Number(server.primary_port || 25565);
        const portInUse = await new Promise<boolean>((resolve) => {
            const probe = net.createServer();
            probe.once('error', () => resolve(true));
            probe.once('listening', () => {
                probe.close(() => resolve(false));
            });
            probe.listen(targetPort, '0.0.0.0');
        });
        if (portInUse && process.platform !== 'win32' && targetPort >= 1024 && targetPort !== config.port) {
            try {
                // Only kill orphan processes on non-panel ports (never kill the panel itself!)
                execSync(
                    `for p in $(lsof -ti :${targetPort} 2>/dev/null || fuser ${targetPort}/tcp 2>/dev/null); do [ "$p" != "${process.pid}" ] && grep -qi java /proc/$p/cmdline 2>/dev/null && kill -9 "$p" 2>/dev/null; done || true`,
                    { stdio: 'ignore', timeout: 3000 }
                );
                await new Promise((r) => setTimeout(r, 400));
            } catch {
                // ignore
            }
        }
        this.appendLog(
            server.uuid,
            managed,
            `Starting Minecraft server using ${javaCheck.runtime.path} (Java ${javaCheck.runtime.rawVersion})`,
            'daemon message'
        );
        this.appendLog(
            server.uuid,
            managed,
            formatJtgConsoleLine(`Starting server runtime (Java ${javaCheck.runtime.rawVersion})...`),
            'console output'
        );

        const detachOnShutdown = Boolean((config as any).detachServersOnShutdown || process.env.DETACH_SERVERS_ON_SHUTDOWN === 'true');
        const child = spawn(javaCheck.runtime.path, jvmArgs, {
            cwd: serverDir,
            detached: detachOnShutdown,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: {
                PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
                HOME: serverDir,
                TERM: 'dumb',
                LANG: process.env.LANG || 'C.UTF-8',
                LC_ALL: process.env.LC_ALL || 'C.UTF-8',
            },
        });

        managed.process = child;
        if (child.pid) {
            protectHostFromChildProcess(child.pid);
            try { fs.writeFileSync(path.join(serverDir, '.astro.pid'), String(child.pid)); } catch {}
        }

        let doneToken = ')! For help, type ';
        try {
            const parsedStartup = JSON.parse(server.config_startup || '{}');
            if (parsedStartup.done) doneToken = parsedStartup.done;
        } catch {
            // use default
        }

        let stdoutCarry = '';
        let stderrCarry = '';

        const processLine = (line: string) => {
            if (!line) return;
            playerManager.ingestLogLine(server.uuid, line);
            ingestMinekubeLogLine(server.uuid, line);
            this.appendLog(server.uuid, managed, line, 'console output');
            if (managed.state === 'starting' && line.includes(doneToken)) {
                this.markServerRunning(server.uuid, managed);
            }
        };

        const createChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
            const text = (isStderr ? stderrCarry : stdoutCarry) + chunk.toString('utf8');
            const parts = text.split(/\r?\n/);
            const carry = parts.pop() || '';
            if (isStderr) stderrCarry = carry;
            else stdoutCarry = carry;

            for (const line of parts) {
                processLine(line);
            }
        };

        child.stdout?.on('data', createChunkHandler(false));
        child.stderr?.on('data', createChunkHandler(true));

        // Smart 60s fallback if JVM stays alive without emitting the standard Done token
        setTimeout(() => {
            if (managed.process === child && managed.state === 'starting') {
                this.markServerRunning(server.uuid, managed);
            }
        }, 60_000);

        child.on('error', (err) => {
            this.appendLog(server.uuid, managed, `Process error: ${err.message}`, 'daemon error');
            void this.flushLogFile(managed);
            managed.process = null;
            managed.state = 'offline';
            managed.startedAt = null;
            try { fs.rmSync(path.join(serverDir, '.astro.pid'), { force: true }); } catch {}
            this.emit(server.uuid, 'status', 'offline');
        });

        child.on('close', (code, signal) => {
            try { fs.rmSync(path.join(serverDir, '.astro.pid'), { force: true }); } catch {}
            stopCrackedBoreTunnel(server.uuid);
            if (stdoutCarry) {
                processLine(stdoutCarry);
                stdoutCarry = '';
            }
            if (stderrCarry) {
                processLine(stderrCarry);
                stderrCarry = '';
            }
            void this.flushLogFile(managed);
            if (managed.stopTimer) {
                clearTimeout(managed.stopTimer);
                managed.stopTimer = null;
            }
            const wasStopRequested = managed.stopRequested;
            playerManager.clearOnline(server.uuid);
            managed.process = null;
            managed.state = 'offline';
            managed.startedAt = null;
            managed.stats.cpu_absolute = 0;
            managed.stats.memory_bytes = 0;
            managed.stats.uptime = 0;
            this.emit(server.uuid, 'status', 'offline');
            this.appendLog(
                server.uuid,
                managed,
                `Server process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`,
                'daemon message'
            );

            // Auto-restart policy
            const policy = server.restart_policy || 'on-failure';
            const shouldRestart = !wasStopRequested && (policy === 'always' || (policy === 'on-failure' && code !== 0));
            if (shouldRestart) {
                const now = Date.now();
                managed.restartTimestamps = managed.restartTimestamps.filter((t) => now - t < 60_000);
                if (managed.restartTimestamps.length < 3) {
                    managed.restartTimestamps.push(now);
                    this.appendLog(server.uuid, managed, 'Auto-restarting server in 3 seconds...', 'daemon message');
                    setTimeout(() => {
                        this.startServer(serverId).catch((e) =>
                            this.appendLog(server.uuid, managed, `Auto-restart failed: ${e.message}`, 'daemon error')
                        );
                    }, 3000);
                } else {
                    this.appendLog(
                        server.uuid,
                        managed,
                        'Crash loop detected (>3 exits in 60s); automatic restart paused.',
                        'daemon error'
                    );
                }
            }
        });
    }

    async stopServer(serverId: number, forceKill = false): Promise<void> {
        const { server } = await this.loadServerContext(serverId);
        const managed = this.servers.get(server.uuid);
        if (!managed || !managed.process) {
            // Also terminate orphaned detached server process tracked via .astro.pid!
            const extPid = this.getExternalServerPid(server.uuid);
            if (extPid) {
                this.emit(server.uuid, 'status', 'stopping');
                try { process.kill(extPid, forceKill ? 'SIGKILL' : 'SIGTERM'); } catch {}
                const deadline = Date.now() + (forceKill ? 3000 : 12_000);
                while (Date.now() < deadline && this.getExternalServerPid(server.uuid) === extPid) {
                    await new Promise((r) => setTimeout(r, 250));
                }
                if (this.getExternalServerPid(server.uuid) === extPid) {
                    try { process.kill(extPid, 'SIGKILL'); } catch {}
                }
                try { fs.rmSync(path.join(config.paths.serversDir, server.uuid, '.astro.pid'), { force: true }); } catch {}
            }
            if (managed) {
                managed.state = 'offline';
            }
            this.emit(server.uuid, 'status', 'offline');
            return;
        }

        managed.stopRequested = true;
        managed.state = 'stopping';
        this.emit(server.uuid, 'status', 'stopping');

        if (forceKill) {
            managed.process.kill('SIGKILL');
            return;
        }

        const stopCmd = server.config_stop || 'stop';
        try {
            if (managed.process.stdin?.writable) {
                managed.process.stdin.write(stopCmd + '\n');
            }
        } catch {
            // ignore
        }

        managed.stopTimer = setTimeout(() => {
            if (managed.process) {
                this.appendLog(server.uuid, managed, 'Graceful stop timed out; sending SIGTERM...', 'daemon message');
                managed.process.kill('SIGTERM');
                setTimeout(() => {
                    if (managed.process) {
                        managed.process.kill('SIGKILL');
                    }
                }, 5000);
            }
        }, 15000);
    }

    sendCommand(uuid: string, command: string): void {
        const managed = this.servers.get(uuid);
        if (!managed || !managed.process || !managed.process.stdin?.writable) {
            throw new Error('Server is not running');
        }
        const cleanCmd = String(command ?? '').replace(/\r?\n$/, '');
        managed.process.stdin.write(cleanCmd + '\n');
    }

    async stopAllServers(): Promise<void> {
        const promises: Promise<void>[] = [];
        for (const managed of this.servers.values()) {
            if (managed.process) {
                promises.push(this.stopServer(managed.serverId, false));
            }
        }
        await Promise.allSettled(promises);
        // Wait up to 18s for running Java servers to flush worlds and exit cleanly
        const deadline = Date.now() + 18_000;
        while (Date.now() < deadline) {
            const anyAlive = Array.from(this.servers.values()).some((m) => m.process !== null);
            if (!anyAlive) break;
            await new Promise((r) => setTimeout(r, 300));
        }
        await Promise.allSettled(Array.from(this.servers.values()).map((m) => this.flushLogFile(m)));
    }

    private async sampleAllServers(): Promise<void> {
        if (this.isSampling) return;
        const activeServers = Array.from(this.servers.values()).filter(
            (m) => Boolean(m.process?.pid) && m.state !== 'offline'
        );
        if (activeServers.length === 0) return;

        this.isSampling = true;
        try {
            const [net, procResults] = await Promise.all([
                readHostNetworkBytesAsync(),
                Promise.all(
                    activeServers.map(async (managed) => ({
                        managed,
                        procStats: await readProcessMemoryAndCpuAsync(managed.process!.pid!),
                    }))
                ),
            ]);
            const now = Date.now();

            for (const { managed, procStats } of procResults) {
                if (procStats) {
                    managed.stats.memory_bytes = procStats.rssBytes;
                    if (managed.lastCpuTicks !== null && managed.lastSampleAt !== null) {
                        const dtSec = Math.max(0.1, (now - managed.lastSampleAt) / 1000);
                        const dTicks = Math.max(0, procStats.cpuTicks - managed.lastCpuTicks);
                        // Linux USER_HZ is typically 100 ticks/sec
                        managed.stats.cpu_absolute = Number(((dTicks / 100 / dtSec) * 100).toFixed(2));
                    }
                    managed.lastCpuTicks = procStats.cpuTicks;
                    managed.lastSampleAt = now;
                }
                managed.stats.uptime = managed.startedAt ? now - managed.startedAt : 0;
                managed.stats.network = { rx_bytes: net.rx, tx_bytes: net.tx };
                managed.stats.state = managed.state;
                this.emit(managed.uuid, 'stats', JSON.stringify(managed.stats));
            }
        } finally {
            this.isSampling = false;
        }
    }
}

export const processManager = new ServerProcessManager();
