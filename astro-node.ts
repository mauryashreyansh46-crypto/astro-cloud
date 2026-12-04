/**
 * Astro-Node — Lightweight Remote VPS Agent for Astro Cloud
 * Runs with zero Docker and zero systemd required (Node.js + Java).
 * Usage:
 *   PANEL_URL=https://your-panel-url NODE_TOKEN_ID=... NODE_TOKEN=... NODE_PORT=8080 npx tsx astro-node.ts
 */
import 'dotenv/config';
import { ChildProcess, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { ensureJavaRuntime } from './backend/src/minecraft/java';
import {
    ensureMinekubeAutoInstalled,
    getMinekubeStatus,
    ingestMinekubeLogLine,
    installMinekubeConnect,
    removeMinekubeConnect,
    startCrackedBoreTunnel,
    stopCrackedBoreTunnel,
} from './backend/src/minecraft/minekub';
import { installModrinthProject, searchModrinthProjects } from './backend/src/minecraft/modrinth';
import { playerManager } from './backend/src/minecraft/playerManager';
import { installMinecraftServer, SupportedSoftware, writeEulaFile, writeServerProperties } from './backend/src/minecraft/software';
import { buildSafeServerJavaArgs } from './backend/src/utils/startup';

const AGENT_VERSION = '2.0.0-astro-node';
const NODE_PORT = Number(process.env.NODE_PORT || process.env.PORT || 8080);
const PANEL_URL = (process.env.PANEL_URL || '').replace(/\/+$/, '');
const NODE_TOKEN_ID = process.env.NODE_TOKEN_ID || '';
const NODE_TOKEN = process.env.NODE_TOKEN || '';
const SERVERS_DIR = path.resolve(process.cwd(), process.env.NODE_SERVERS_DIR || 'storage/node-servers');
const LOGS_DIR = path.resolve(process.cwd(), process.env.NODE_LOGS_DIR || 'storage/node-logs');

fs.mkdirSync(SERVERS_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

if (!NODE_TOKEN_ID || !NODE_TOKEN) {
    console.error('[astro-node] ERROR: NODE_TOKEN_ID and NODE_TOKEN environment variables are required.');
    process.exit(1);
}

interface AgentProc {
    uuid: string;
    process: ChildProcess | null;
    state: 'offline' | 'starting' | 'running' | 'stopping';
    startedAt: number | null;
    logs: string[];
    listeners: Set<(event: string, data: string) => void>;
}

const procs = new Map<string, AgentProc>();

function getProc(uuid: string): AgentProc {
    let p = procs.get(uuid);
    if (!p) {
        p = { uuid, process: null, state: 'offline', startedAt: null, logs: [], listeners: new Set() };
        procs.set(uuid, p);
    }
    return p;
}

function emitProc(p: AgentProc, event: string, data: string): void {
    if (event === 'console output' || event === 'daemon message' || event === 'daemon error') {
        p.logs.push(data);
        if (p.logs.length > 500) p.logs.shift();
    }
    for (const fn of p.listeners) {
        try {
            fn(event, data);
        } catch {
            // ignore
        }
    }
}

function getSafeServerDir(uuid: string): string {
    const clean = path.basename(uuid);
    const dir = path.join(SERVERS_DIR, clean);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function safeFilePath(serverDir: string, rel: string): string {
    const clean = rel.replace(/^\/+/, '');
    const resolved = path.resolve(serverDir, clean);
    if (resolved !== serverDir && !resolved.startsWith(serverDir + path.sep)) {
        throw new Error('Path traversal denied');
    }
    return resolved;
}

function requireAgentAuth(req: Request, res: Response, next: NextFunction): void {
    const auth = req.headers.authorization || '';
    const expected = `Bearer ${NODE_TOKEN_ID}.${NODE_TOKEN}`;
    if (auth !== expected) {
        res.status(401).json({ error: 'Unauthorized astro-node token' });
        return;
    }
    next();
}

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.text({ type: 'text/plain', limit: '50mb' }));

app.get('/healthz', (_req, res) => {
    res.json({ ok: true, agent: 'astro-node', version: AGENT_VERSION, uptime: process.uptime() });
});

app.use('/agent', requireAgentAuth);

app.post('/agent/servers/:uuid/power', async (req, res) => {
    const uuid = req.params.uuid;
    const { action, serverMeta } = req.body || {};
    const p = getProc(uuid);
    const serverDir = getSafeServerDir(uuid);

    try {
        if (action === 'start' || action === 'restart') {
            if (p.process && action === 'restart') {
                p.process.kill('SIGTERM');
                await new Promise((r) => setTimeout(r, 1500));
            }
            if (p.process) {
                res.json({ ok: true, state: p.state });
                return;
            }
            const mcVersion = String(serverMeta?.mcVersion || 'latest');
            const software = String(serverMeta?.software || 'paper') as SupportedSoftware;
            const jarFile = String(serverMeta?.jarFile || 'server.jar');
            const port = Number(serverMeta?.port || 25565);
            const name = String(serverMeta?.name || 'Astro Cloud Server');
            const memory = Number(serverMeta?.memory || 0);

            p.state = 'starting';
            p.startedAt = Date.now();
            emitProc(p, 'status', 'starting');
            res.json({ ok: true, state: 'starting' });

            void (async () => {
                try {
                    if (!fs.existsSync(path.join(serverDir, jarFile))) {
                        emitProc(p, 'daemon message', `Installing ${software} (${mcVersion})...`);
                        await installMinecraftServer({
                            serverDir,
                            software,
                            mcVersion,
                            jarFile,
                            serverPort: port,
                            serverName: name,
                            onLog: (line) => emitProc(p, 'console output', line),
                        });
                    }
                    writeServerProperties(serverDir, port, name);
                    writeEulaFile(serverDir, true);

                    await ensureMinekubeAutoInstalled(uuid, serverDir, software, (line) => emitProc(p, 'daemon message', line));

                    try {
                        const propsPath = path.join(serverDir, 'server.properties');
                        if (fs.existsSync(propsPath) && /^online-mode\s*=\s*false/mi.test(fs.readFileSync(propsPath, 'utf8'))) {
                            void startCrackedBoreTunnel(uuid, port)
                                .then((b) => {
                                    if (b.endpoint) {
                                        emitProc(p, 'daemon message', `[Astro Cloud] Cracked + Premium Direct IP ready: ${b.endpoint}`);
                                    }
                                })
                                .catch(() => {});
                        }
                    } catch {}

                    const portInUse = await new Promise<boolean>((resolve) => {
                        const probe = net.createServer();
                        probe.once('error', () => resolve(true));
                        probe.once('listening', () => {
                            probe.close(() => resolve(false));
                        });
                        probe.listen(port, '0.0.0.0');
                    });
                    if (portInUse && process.platform !== 'win32') {
                        try {
                            execSync(`fuser -k ${port}/tcp 2>/dev/null || lsof -ti :${port} | xargs -r kill -9 2>/dev/null || true`, { stdio: 'ignore' });
                            await new Promise((r) => setTimeout(r, 400));
                        } catch {
                            // ignore
                        }
                    }

                    const javaCheck = await ensureJavaRuntime({ mcVersion }, (line) => emitProc(p, 'console output', line));
                    if (!javaCheck.runtime || !javaCheck.compatible) {
                        throw new Error(javaCheck.reason || 'No compatible Java runtime');
                    }

                    const jvmArgs = buildSafeServerJavaArgs(
                        serverMeta?.startup || `java -Xms128M -jar ${jarFile} nogui`,
                        { SERVER_JARFILE: jarFile, SERVER_MEMORY: String(memory) },
                        memory
                    );

                    const child = spawn(javaCheck.runtime.path, jvmArgs, {
                        cwd: serverDir,
                        stdio: ['pipe', 'pipe', 'pipe'],
                    });
                    p.process = child;

                    const onText = (chunk: Buffer) => {
                        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
                            if (!line.trim()) continue;
                            playerManager.ingestLogLine(uuid, line);
                            ingestMinekubeLogLine(uuid, line);
                            emitProc(p, 'console output', line);
                            if (p.state === 'starting' && line.includes(')! For help, type ')) {
                                p.state = 'running';
                                emitProc(p, 'status', 'running');
                            }
                        }
                    };
                    child.stdout?.on('data', onText);
                    child.stderr?.on('data', onText);
                    setTimeout(() => {
                        if (p.process === child && p.state === 'starting') {
                            p.state = 'running';
                            emitProc(p, 'status', 'running');
                        }
                    }, 5000);
                    child.on('close', (code) => {
                        stopCrackedBoreTunnel(uuid);
                        playerManager.clearOnline(uuid);
                        p.process = null;
                        p.state = 'offline';
                        p.startedAt = null;
                        emitProc(p, 'status', 'offline');
                        emitProc(p, 'daemon message', `Process exited (code=${code ?? 'null'})`);
                    });
                } catch (err: any) {
                    p.process = null;
                    p.state = 'offline';
                    emitProc(p, 'daemon message', `Start error: ${err?.message || String(err)}`);
                    emitProc(p, 'status', 'offline');
                }
            })();
            return;
        } else if (action === 'stop' || action === 'kill') {
            if (!p.process) {
                p.state = 'offline';
                emitProc(p, 'status', 'offline');
            } else if (action === 'kill') {
                p.process.kill('SIGKILL');
            } else {
                p.state = 'stopping';
                emitProc(p, 'status', 'stopping');
                p.process.stdin?.write('stop\n');
            }
        }
        res.json({ ok: true, state: p.state });
    } catch (err) {
        res.status(500).json({ error: (err as Error).message });
    }
});

app.post('/agent/servers/:uuid/command', (req, res) => {
    const p = getProc(req.params.uuid);
    const cmd = String(req.body?.command || '').trim();
    if (!p.process || !p.process.stdin?.writable) {
        res.status(400).json({ error: 'Server is offline on remote node' });
        return;
    }
    p.process.stdin.write(cmd + '\n');
    res.status(204).end();
});

app.get('/agent/servers/:uuid/resources', (req, res) => {
    const p = getProc(req.params.uuid);
    let memBytes = 0;
    if (p.process?.pid && process.platform === 'linux') {
        try {
            const st = fs.readFileSync(`/proc/${p.process.pid}/status`, 'utf8');
            const m = st.match(/VmRSS:\s+(\d+)\s+kB/);
            if (m) memBytes = Number(m[1]) * 1024;
        } catch {}
    }
    res.json({
        state: p.state,
        uptime: p.startedAt ? Date.now() - p.startedAt : 0,
        memory_bytes: memBytes,
        cpu_absolute: 0,
        disk_bytes: 0,
        network: { rx_bytes: 0, tx_bytes: 0 },
    });
});

app.get('/agent/servers/:uuid/players', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    res.json(playerManager.getSnapshot(req.params.uuid, dir));
});

app.post('/agent/servers/:uuid/players/action', (req, res) => {
    const p = getProc(req.params.uuid);
    if (!p.process || !p.process.stdin?.writable) {
        res.status(400).json({ error: 'Server must be running to run player commands' });
        return;
    }
    const { action, ...rest } = req.body || {};
    const built = playerManager.buildPlayerCommand(String(action || ''), rest);
    p.process.stdin.write(built.command + '\n');
    res.json({ ok: true, command: built.command, summary: built.eventSummary });
});

app.post('/agent/servers/:uuid/software', async (req, res) => {
    const uuid = req.params.uuid;
    const p = getProc(uuid);
    if (p.process) {
        p.process.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 2000));
    }
    const dir = getSafeServerDir(uuid);
    const { software, mcVersion, jarFile, port, name } = req.body || {};
    const out = await installMinecraftServer({
        serverDir: dir,
        software: software as SupportedSoftware,
        mcVersion: String(mcVersion || 'latest'),
        jarFile: String(jarFile || 'server.jar'),
        serverPort: Number(port || 25565),
        serverName: String(name || 'Astro Cloud Server'),
        onLog: (line) => emitProc(p, 'console output', line),
    });
    res.json({ ok: true, installedMcVersion: out.installedMcVersion });
});

app.get('/agent/servers/:uuid/minekube', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    res.json(getMinekubeStatus(req.params.uuid, dir, String(req.query.software || 'paper')));
});

app.post('/agent/servers/:uuid/minekube', async (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const out = await installMinekubeConnect(req.params.uuid, dir, String(req.body?.software || 'paper'), req.body?.customEndpoint);
    res.json(out);
});

app.delete('/agent/servers/:uuid/minekube', async (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    await removeMinekubeConnect(req.params.uuid, dir);
    res.status(204).end();
});

app.post('/agent/servers/:uuid/minekube/bore', async (req, res) => {
    const out = await startCrackedBoreTunnel(req.params.uuid, Number(req.body?.port || 25565));
    res.json(out);
});

app.delete('/agent/servers/:uuid/minekube/bore', (_req, res) => {
    stopCrackedBoreTunnel(_req.params.uuid);
    res.status(204).end();
});

app.get('/agent/servers/:uuid/files/list', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const target = safeFilePath(dir, String(req.query.directory || '/'));
    const entries = fs.existsSync(target) ? fs.readdirSync(target, { withFileTypes: true }) : [];
    res.json(
        entries.map((e) => {
            const st = fs.statSync(path.join(target, e.name));
            return {
                name: e.name,
                isFile: e.isFile(),
                isDirectory: e.isDirectory(),
                size: st.size,
                modifiedAt: st.mtime.toISOString(),
            };
        })
    );
});

app.get('/agent/servers/:uuid/files/contents', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const target = safeFilePath(dir, String(req.query.file || ''));
    res.type('text/plain').send(fs.readFileSync(target, 'utf8'));
});

app.post('/agent/servers/:uuid/files/write', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const target = safeFilePath(dir, String(req.query.file || ''));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    res.status(204).end();
});

app.post('/agent/servers/:uuid/files/create-folder', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const rootDir = String(req.body?.root || '/');
    const name = String(req.body?.name || '').replace(/[/\\]/g, '');
    if (name) {
        fs.mkdirSync(safeFilePath(dir, path.posix.join(rootDir, name)), { recursive: true });
    }
    res.status(204).end();
});

app.put('/agent/servers/:uuid/files/rename', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const rootDir = String(req.body?.root || '/');
    for (const item of Array.isArray(req.body?.files) ? req.body.files : []) {
        const from = safeFilePath(dir, path.posix.join(rootDir, String(item.from || '')));
        const to = safeFilePath(dir, path.posix.join(rootDir, String(item.to || '')));
        if (fs.existsSync(from)) fs.renameSync(from, to);
    }
    res.status(204).end();
});

app.post('/agent/servers/:uuid/files/delete', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const rootDir = String(req.body?.root || '/');
    for (const name of Array.isArray(req.body?.files) ? req.body.files : []) {
        const target = safeFilePath(dir, path.posix.join(rootDir, String(name)));
        fs.rmSync(target, { recursive: true, force: true });
    }
    res.status(204).end();
});

app.post('/agent/servers/:uuid/plugins/install', async (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const { projectId, software, mcVersion } = req.body || {};
    const out = await installModrinthProject(String(projectId), dir, String(software || 'paper'), mcVersion);
    res.json(out);
});

app.get('/agent/servers/:uuid/online-mode', (req, res) => {
    const dir = getSafeServerDir(req.params.uuid);
    const propsPath = path.join(dir, 'server.properties');
    let onlineMode = true;
    try {
        if (fs.existsSync(propsPath)) {
            const m = fs.readFileSync(propsPath, 'utf8').match(/^online-mode=(true|false)/m);
            if (m) onlineMode = m[1] === 'true';
        }
    } catch {}
    res.json({ onlineMode });
});

app.post('/agent/servers/:uuid/online-mode', (req, res) => {
    const onlineMode = Boolean(req.body?.onlineMode);
    const dir = getSafeServerDir(req.params.uuid);
    const propsPath = path.join(dir, 'server.properties');
    const setProp = (raw: string, key: string, val: string) =>
        new RegExp(`^${key}=`, 'm').test(raw)
            ? raw.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${val}`)
            : `${raw.trimEnd()}\n${key}=${val}\n`;
    let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
    raw = setProp(raw, 'online-mode', onlineMode ? 'true' : 'false');
    raw = setProp(raw, 'enforce-secure-profile', onlineMode ? 'true' : 'false');
    fs.writeFileSync(propsPath, raw);
    for (const rel of ['plugins/connect/config.yml', 'plugins/MinekubeConnect/config.yml', 'plugins/Gate/config.yml']) {
        const p = path.join(dir, rel);
        if (!fs.existsSync(p)) continue;
        let cfg = fs.readFileSync(p, 'utf8');
        if (/allowOfflineModePlayers\s*:/i.test(cfg)) {
            cfg = cfg.replace(/allowOfflineModePlayers\s*:\s*(true|false)/gi, `allowOfflineModePlayers: ${!onlineMode}`);
        } else if (rel.includes('plugins/connect/')) {
            if (/^connect:\s*$/m.test(cfg)) {
                cfg = cfg.replace(/^connect:\s*$/m, `connect:\n  allowOfflineModePlayers: ${!onlineMode}`);
            } else {
                cfg += `\nallowOfflineModePlayers: ${!onlineMode}\n`;
            }
        }
        if (/onlineMode\s*:/i.test(cfg)) {
            cfg = cfg.replace(/onlineMode\s*:\s*(true|false)/gi, `onlineMode: ${onlineMode}`);
        }
        fs.writeFileSync(p, cfg);
    }
    res.json({ ok: true, onlineMode });
});

app.post('/agent/servers/:uuid/motd', (req, res) => {
    const motd = String(req.body?.motd || '').trim();
    const dir = getSafeServerDir(req.params.uuid);
    const propsPath = path.join(dir, 'server.properties');
    let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
    raw = /^motd=/m.test(raw) ? raw.replace(/^motd=.*$/m, `motd=${motd}`) : `${raw.trimEnd()}\nmotd=${motd}\n`;
    fs.writeFileSync(propsPath, raw);
    res.json({ ok: true, motd });
});

app.post('/agent/servers/:uuid/icon', async (req, res) => {
    const iconUrl = String(req.body?.iconUrl || '').trim();
    const iconBase64 = String(req.body?.iconBase64 || '').trim();
    const dir = getSafeServerDir(req.params.uuid);
    const iconPath = path.join(dir, 'server-icon.png');
    let buf: Buffer;
    if (iconBase64) {
        buf = Buffer.from(iconBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    } else {
        const r = await fetch(iconUrl);
        if (!r.ok) { res.status(400).json({ error: `HTTP ${r.status}` }); return; }
        buf = Buffer.from(await r.arrayBuffer());
    }
    fs.writeFileSync(iconPath, buf);
    res.json({ ok: true });
});

app.get('/agent/plugins/search', async (req, res) => {
    const hits = await searchModrinthProjects(String(req.query.q || ''), String(req.query.software || 'paper'));
    res.json({ hits });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', 'http://localhost');
    const match = url.pathname.match(/^\/agent\/ws\/servers\/([a-f0-9-]+)\/?$/i);
    const token = url.searchParams.get('token') || '';
    if (!match || token !== `${NODE_TOKEN_ID}.${NODE_TOKEN}`) {
        socket.destroy();
        return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
        const uuid = match[1];
        const p = getProc(uuid);
        const listener = (event: string, data: string) => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ event, args: data ? [data] : [] }));
            }
        };
        p.listeners.add(listener);
        listener('status', p.state);
        for (const l of p.logs) listener('console output', l);

        ws.on('message', (raw) => {
            try {
                const msg = JSON.parse(raw.toString());
                if (msg.event === 'send command' && p.process?.stdin?.writable) {
                    p.process.stdin.write(String(msg.args?.[0] || '') + '\n');
                }
            } catch {
                // ignore
            }
        });
        ws.on('close', () => p.listeners.delete(listener));
    });
});

async function sendHeartbeat(): Promise<void> {
    if (!PANEL_URL) return;
    const base = PANEL_URL.replace(/\/+$/, '');
    try {
        await fetch(`${base}/api/node-agent/heartbeat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${NODE_TOKEN_ID}.${NODE_TOKEN}`,
            },
            body: JSON.stringify({
                version: AGENT_VERSION,
                systemInfo: {
                    hostname: os.hostname(),
                    platform: `${os.platform()} ${os.arch()}`,
                    cpus: os.cpus().length,
                    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
                    freeMemMb: Math.round(os.freemem() / 1024 / 1024),
                },
            }),
        });
    } catch {
        // retry on next interval
    }
}

function connectReverseTunnel(): void {
    if (!PANEL_URL || !NODE_TOKEN_ID || !NODE_TOKEN) return;
    const base = PANEL_URL.replace(/\/+$/, '').replace(/^http/i, 'ws');
    const wsUrl = `${base}/ws/node-agent?tokenId=${encodeURIComponent(NODE_TOKEN_ID)}&token=${encodeURIComponent(NODE_TOKEN)}`;
    const ws = new WebSocket(wsUrl);
    const activeListeners = new Map<string, (event: string, data: string) => void>();

    ws.on('open', () => {
        console.log(`[astro-node] Reverse WebSocket tunnel connected to ${PANEL_URL}`);
    });

    ws.on('message', async (raw) => {
        let msg: any;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg.type === 'rpc' && msg.id) {
            try {
                const headers: Record<string, string> = { Authorization: `Bearer ${NODE_TOKEN_ID}.${NODE_TOKEN}` };
                const init: RequestInit = { method: String(msg.method || 'GET'), headers };
                if (msg.body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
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
            } catch (err: any) {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'rpc_res', id: msg.id, status: 500, body: err?.message || 'RPC error' }));
                }
            }
        } else if (msg.type === 'ws_sub' && msg.uuid) {
            const uuid = String(msg.uuid);
            const p = getProc(uuid);
            if (!activeListeners.has(uuid)) {
                const listener = (event: string, data: string) => {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: 'ws_event', uuid, event, data }));
                    }
                };
                activeListeners.set(uuid, listener);
                p.listeners.add(listener);
            }
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ws_event', uuid, event: 'status', data: p.state }));
                for (const l of p.logs) {
                    ws.send(JSON.stringify({ type: 'ws_event', uuid, event: 'console output', data: l }));
                }
            }
        } else if (msg.type === 'ws_cmd' && msg.uuid) {
            const p = getProc(String(msg.uuid));
            if (p.process?.stdin?.writable) {
                p.process.stdin.write(String(msg.command || '') + '\n');
            }
        }
    });

    const cleanup = () => {
        for (const [uuid, fn] of activeListeners) {
            getProc(uuid).listeners.delete(fn);
        }
        activeListeners.clear();
        setTimeout(connectReverseTunnel, 3000);
    };

    ws.on('close', cleanup);
    ws.on('error', () => {
        try { ws.close(); } catch {}
    });
}

server.listen(NODE_PORT, '0.0.0.0', () => {
    console.log(`[astro-node] Astro Cloud Remote Node Agent listening on port ${NODE_PORT}`);
    if (PANEL_URL) {
        void sendHeartbeat();
        setInterval(() => void sendHeartbeat(), 15_000);
        connectReverseTunnel();
    }
});
