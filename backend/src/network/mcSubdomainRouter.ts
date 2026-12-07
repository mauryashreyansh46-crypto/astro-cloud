import { ChildProcess, spawn } from 'node:child_process';
import net from 'node:net';
import { db } from '../database/connection';
import { ensureBoreBinary } from '../minecraft/minekub';
import { getNodeForServer, hasActiveAgentTunnel, isRemoteNode, openRemoteTcpStream } from '../nodes/nodeBridge';
import { processManager } from '../processes/ServerProcessManager';
import { logger } from '../utils/logger';
import {
    formatSubdomainFqdn,
    getRoutingSettings,
    registerRouterRelayEndpointProvider,
    syncAllServerCloudflareDns,
} from './subdomains';
import { getAllKnownPlayDomainNames } from './playDomains';

export interface ParsedMcHandshake {
    protocolVersion: number;
    serverAddress: string;
    serverPort: number;
    nextState: number; // 1 = status ping, 2 = login, 3 = transfer
    packetLength: number;
}

function readVarInt(buf: Buffer, offset: number): { value: number; next: number } | 'incomplete' | 'invalid' {
    let value = 0;
    let position = 0;
    let cursor = offset;
    while (cursor < buf.length) {
        const byte = buf[cursor++];
        value |= (byte & 0x7f) << position;
        if ((byte & 0x80) === 0) {
            return { value, next: cursor };
        }
        position += 7;
        if (position >= 35) return 'invalid';
    }
    return 'incomplete';
}

function writeVarInt(val: number): Buffer {
    const out: number[] = [];
    let v = val >>> 0;
    do {
        let byte = v & 0x7f;
        v >>>= 7;
        if (v !== 0) byte |= 0x80;
        out.push(byte);
    } while (v !== 0);
    return Buffer.from(out);
}

function wrapMcPacket(packetId: number, payload: Buffer): Buffer {
    const idBuf = writeVarInt(packetId);
    const body = Buffer.concat([idBuf, payload]);
    return Buffer.concat([writeVarInt(body.length), body]);
}

function writeMcString(str: string): Buffer {
    const b = Buffer.from(str, 'utf8');
    return Buffer.concat([writeVarInt(b.length), b]);
}

/**
 * Cleans Forge/FML (`host\0FML3\0`), Bungee/Realms suffixes, and trailing DNS dots.
 */
export function normalizeHandshakeHost(raw: string): string {
    return String(raw || '')
        .split('\0')[0]
        .split('///')[0]
        .trim()
        .toLowerCase()
        .replace(/\.+$/, '');
}

/**
 * Parses a standard Minecraft Java Edition Handshake packet (packetId = 0x00).
 * Works for Vanilla, Paper, Purpur, Leaf, Fabric, Forge, NeoForge, Quilt, Velocity, BungeeCord, Cracked & Premium!
 */
export function parseMinecraftHandshake(buf: Buffer): ParsedMcHandshake | 'incomplete' | null {
    if (buf.length === 0) return 'incomplete';
    // Ignore legacy 1.6 SLP ping (0xFE)
    if (buf[0] === 0xfe) return null;

    const lenRes = readVarInt(buf, 0);
    if (lenRes === 'incomplete') return 'incomplete';
    if (lenRes === 'invalid' || lenRes.value <= 0 || lenRes.value > 2048) return null;

    const totalLen = lenRes.next + lenRes.value;
    if (buf.length < totalLen) return 'incomplete';

    const idRes = readVarInt(buf, lenRes.next);
    if (idRes === 'incomplete' || idRes === 'invalid' || idRes.value !== 0x00) return null;

    const protoRes = readVarInt(buf, idRes.next);
    if (protoRes === 'incomplete' || protoRes === 'invalid') return null;

    const hostLenRes = readVarInt(buf, protoRes.next);
    if (hostLenRes === 'incomplete' || hostLenRes === 'invalid' || hostLenRes.value < 0 || hostLenRes.value > 512) {
        return null;
    }
    const hostEnd = hostLenRes.next + hostLenRes.value;
    if (hostEnd + 2 > totalLen) return null;

    const rawHost = buf.subarray(hostLenRes.next, hostEnd).toString('utf8');
    const serverPort = buf.readUInt16BE(hostEnd);
    const nextStateRes = readVarInt(buf, hostEnd + 2);
    if (nextStateRes === 'incomplete' || nextStateRes === 'invalid') return null;

    return {
        protocolVersion: protoRes.value,
        serverAddress: normalizeHandshakeHost(rawHost),
        serverPort,
        nextState: nextStateRes.value,
        packetLength: totalLen,
    };
}

function sendOfflineStatusOrDisconnect(sock: net.Socket, handshake: ParsedMcHandshake, message: string): void {
    try {
        if (handshake.nextState === 1) {
            // Status list ping response
            const json = JSON.stringify({
                version: { name: 'Offline', protocol: handshake.protocolVersion || 769 },
                players: { max: 0, online: 0 },
                description: { text: message },
            });
            sock.write(wrapMcPacket(0x00, writeMcString(json)));
            setTimeout(() => {
                try { sock.end(); } catch {}
            }, 350);
        } else {
            // Login disconnect packet (0x00 in Login state)
            const json = JSON.stringify({ text: message });
            sock.end(wrapMcPacket(0x00, writeMcString(json)));
        }
    } catch {
        try { sock.destroy(); } catch {}
    }
}

interface RouteTarget {
    id: number;
    uuid: string;
    name: string;
    nodeId: number;
    port: number;
    status: string | null;
    subdomain: string | null;
    customDomain: string | null;
}

let routeCache: { at: number; byHost: Map<string, RouteTarget> } | null = null;
const ROUTE_CACHE_TTL_MS = 3_000;

export function invalidateMcRouterCache(): void {
    routeCache = null;
}

async function resolveRouteTarget(host: string): Promise<RouteTarget | null> {
    if (!host) return null;
    const now = Date.now();
    if (!routeCache || now - routeCache.at > ROUTE_CACHE_TTL_MS) {
        const [settings, knownDomains] = await Promise.all([
            getRoutingSettings(),
            getAllKnownPlayDomainNames(),
        ]);
        const domainSet = new Set<string>(knownDomains);
        if (settings.baseDomain) domainSet.add(settings.baseDomain.toLowerCase());
        const rows = await db.query<any>(
            `SELECT s.id, s.uuid, s.name, s.node_id, s.status, s.subdomain, s.custom_domain,
                    COALESCE(a.port, 25565) AS port
             FROM servers s
             LEFT JOIN allocations a ON a.id = s.allocation_id`
        );
        const byHost = new Map<string, RouteTarget>();
        for (const r of rows) {
            const target: RouteTarget = {
                id: Number(r.id),
                uuid: String(r.uuid),
                name: String(r.name),
                nodeId: Number(r.node_id || 1),
                port: Number(r.port || 25565),
                status: r.status || null,
                subdomain: r.subdomain ? String(r.subdomain).trim().toLowerCase() : null,
                customDomain: r.custom_domain ? String(r.custom_domain).trim().toLowerCase() : null,
            };
            if (target.customDomain) {
                byHost.set(target.customDomain, target);
            }
            if (target.subdomain) {
                // Index across active domain AND all saved backup/previous play domains for zero-downtime switching!
                for (const dom of domainSet) {
                    const fqdn = formatSubdomainFqdn(target.subdomain, dom);
                    if (fqdn && !byHost.has(fqdn)) byHost.set(fqdn, target);
                }
                byHost.set(`__label__:${target.subdomain}`, target);
            }
        }
        routeCache = { at: now, byHost };
    }

    const direct = routeCache.byHost.get(host);
    if (direct) return direct;

    // Fallback: match leftmost label against subdomain for active OR any saved play domain
    const [settings, knownDomains] = await Promise.all([
        getRoutingSettings(),
        getAllKnownPlayDomainNames(),
    ]);
    const checkDomains = settings.baseDomain ? [settings.baseDomain, ...knownDomains] : knownDomains;
    for (const dom of checkDomains) {
        if (dom && host.endsWith(`.${dom}`)) {
            const prefix = host.slice(0, -(dom.length + 1));
            if (prefix && !prefix.includes('.')) {
                return routeCache.byHost.get(`__label__:${prefix}`) || null;
            }
        }
    }
    return null;
}

let routerServer: net.Server | null = null;
let routerListeningPort: number | null = null;
let routerLastError: string | null = null;
let activeConnections = 0;

// Built-in self-healing free NAT relay (`bore local <routerPort> --to bore.pub`)
// Exposes the MC Hostname Router worldwide with ZERO public IP & ZERO playit.gg account,
// and auto-syncs every `<server>.<baseDomain>` Cloudflare SRV record whenever the port connects/rotates!
let relayProc: ChildProcess | null = null;
let relayEndpoint: { host: string; port: number } | null = null;
let relayError: string | null = null;
let relayWanted = false;
let relayTargetPort: number | null = null;
let relayReconnectTimer: NodeJS.Timeout | null = null;
let relayBackoffMs = 3000;

registerRouterRelayEndpointProvider(() => relayEndpoint);

function stopRouterRelay(): void {
    relayWanted = false;
    relayTargetPort = null;
    if (relayReconnectTimer) {
        clearTimeout(relayReconnectTimer);
        relayReconnectTimer = null;
    }
    if (relayProc) {
        try {
            relayProc.kill('SIGTERM');
        } catch {}
        relayProc = null;
    }
    relayEndpoint = null;
    relayError = null;
    relayBackoffMs = 3000;
}

async function startRouterRelay(port: number): Promise<void> {
    if (relayProc && relayTargetPort === port && relayWanted) {
        return;
    }
    stopRouterRelay();
    relayWanted = true;
    relayTargetPort = port;
    relayError = null;

    let boreBin: string;
    try {
        boreBin = await ensureBoreBinary();
    } catch (err) {
        relayError = `Could not prepare bore binary: ${(err as Error).message}`;
        logger.warn('MC Router Auto-Bore relay unavailable', { err: relayError });
        return;
    }

    if (!relayWanted || relayTargetPort !== port) return;

    const child = spawn(boreBin, ['local', String(port), '--to', 'bore.pub'], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    relayProc = child;

    await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(finish, 8000);

        const onData = (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            const m = text.match(/bore\.pub:(\d{2,5})/i);
            if (m) {
                const assignedPort = Number(m[1]);
                if (Number.isInteger(assignedPort) && assignedPort >= 1 && assignedPort <= 65535) {
                    const prevPort = relayEndpoint?.port;
                    relayEndpoint = { host: 'bore.pub', port: assignedPort };
                    relayError = null;
                    relayBackoffMs = 3000;
                    logger.info(`MC Router Free NAT Relay active: bore.pub:${assignedPort} -> 127.0.0.1:${port}`);
                    if (prevPort !== assignedPort) {
                        // Automatically refresh all `<server>.<baseDomain>` Cloudflare SRV records!
                        void getRoutingSettings(true)
                            .then((s) => {
                                if (s.cfApiToken && !s.targetHost) {
                                    return syncAllServerCloudflareDns({
                                        overrideTargetHost: 'bore.pub',
                                        overrideTargetPort: assignedPort,
                                    });
                                }
                                return null;
                            })
                            .catch(() => {});
                    }
                    finish();
                }
            }
        };

        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.on('error', (err) => {
            if (relayProc === child) {
                relayProc = null;
                relayEndpoint = null;
                relayError = err.message;
            }
            finish();
        });
        child.on('exit', (code) => {
            const wasActive = relayProc === child;
            if (wasActive) {
                relayProc = null;
                relayEndpoint = null;
            }
            finish();
            if (wasActive && relayWanted && relayTargetPort === port) {
                const waitMs = relayBackoffMs;
                relayBackoffMs = Math.min(20_000, Math.floor(relayBackoffMs * 1.8));
                relayError = `Reconnecting relay (exit ${code ?? 'null'})…`;
                relayReconnectTimer = setTimeout(() => {
                    relayReconnectTimer = null;
                    if (relayWanted && relayTargetPort === port) {
                        void startRouterRelay(port);
                    }
                }, waitMs);
                relayReconnectTimer.unref?.();
            }
        });
    });
}

export function getMcRouterStatus() {
    return {
        running: Boolean(routerServer && routerServer.listening),
        port: routerListeningPort,
        activeConnections,
        lastError: routerLastError,
        relayActive: Boolean(relayProc && relayEndpoint),
        relayEndpoint: relayEndpoint ? `${relayEndpoint.host}:${relayEndpoint.port}` : null,
        relayError,
    };
}

async function handleClientSocket(client: net.Socket): Promise<void> {
    activeConnections++;
    client.once('close', () => {
        activeConnections = Math.max(0, activeConnections - 1);
    });
    client.setNoDelay(true);
    client.setTimeout(15_000, () => {
        try { client.destroy(); } catch {}
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let decided = false;

    const onData = (chunk: Buffer) => {
        if (decided) return;
        chunks.push(chunk);
        totalBytes += chunk.length;
        if (totalBytes > 4096) {
            decided = true;
            client.destroy();
            return;
        }
        const combined = Buffer.concat(chunks);
        const hs = parseMinecraftHandshake(combined);
        if (hs === 'incomplete') return;
        decided = true;
        client.removeListener('data', onData);
        client.pause();

        if (!hs) {
            client.destroy();
            return;
        }

        void (async () => {
            try {
                const target = await resolveRouteTarget(hs.serverAddress);
                if (!target) {
                    sendOfflineStatusOrDisconnect(
                        client,
                        hs,
                        `§cNo Minecraft server found for "${hs.serverAddress}".\n§7Check the server subdomain in your panel.`
                    );
                    return;
                }
                if (target.status === 'suspended') {
                    sendOfflineStatusOrDisconnect(client, hs, `§cServer "${target.name}" is suspended.`);
                    return;
                }

                // Prevent infinite routing loop if a local server uses the exact same port as the router!
                const node = await getNodeForServer(target.nodeId);
                if (!isRemoteNode(node)) {
                    if (routerListeningPort && target.port === routerListeningPort) {
                        sendOfflineStatusOrDisconnect(
                            client,
                            hs,
                            `§ePort conflict: "${target.name}" shares port ${target.port} with the hostname router.\n§7Move this server to port ${target.port + 1}.`
                        );
                        return;
                    }
                    const state = processManager.getState(target.uuid);
                    if (state === 'offline') {
                        sendOfflineStatusOrDisconnect(
                            client,
                            hs,
                            `§e${target.name} §7is currently offline.\n§aStart it from your control panel to join!`
                        );
                        return;
                    }
                    const upstream = net.connect({ host: '127.0.0.1', port: target.port });
                    upstream.setNoDelay(true);
                    upstream.once('connect', () => {
                        client.setTimeout(0);
                        upstream.write(combined);
                        client.resume();
                        client.pipe(upstream);
                        upstream.pipe(client);
                    });
                    upstream.once('error', () => {
                        sendOfflineStatusOrDisconnect(
                            client,
                            hs,
                            `§e${target.name} §7is starting up or unreachable.\n§7Please retry in a few seconds.`
                        );
                    });
                    client.once('error', () => upstream.destroy());
                    client.once('close', () => upstream.destroy());
                    upstream.once('close', () => client.destroy());
                    return;
                }

                // Remote node: proxy directly over the existing Reverse WebSocket Tunnel (works behind NAT!)
                if (hasActiveAgentTunnel(node!.id)) {
                    const stream = await openRemoteTcpStream(node!.id, target.port, combined);
                    client.setTimeout(0);
                    stream.onData((data) => {
                        if (!client.destroyed) client.write(data);
                    });
                    stream.onClose(() => {
                        if (!client.destroyed) client.end();
                    });
                    client.on('data', (d) => stream.write(d));
                    client.once('close', () => stream.close());
                    client.once('error', () => stream.close());
                    client.resume();
                    return;
                }

                // Fallback: direct TCP to remote node FQDN if it has a public IP
                const remoteHost = node!.fqdn.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
                const upstream = net.connect({ host: remoteHost, port: target.port });
                upstream.setNoDelay(true);
                upstream.once('connect', () => {
                    client.setTimeout(0);
                    upstream.write(combined);
                    client.resume();
                    client.pipe(upstream);
                    upstream.pipe(client);
                });
                upstream.once('error', () => {
                    sendOfflineStatusOrDisconnect(
                        client,
                        hs,
                        `§cNode "${node!.name}" or server "${target.name}" is currently offline.`
                    );
                });
                client.once('error', () => upstream.destroy());
                client.once('close', () => upstream.destroy());
                upstream.once('close', () => client.destroy());
            } catch (err) {
                sendOfflineStatusOrDisconnect(
                    client,
                    hs,
                    `§eServer unreachable: §7${(err as Error).message || 'offline'}`
                );
            }
        })();
    };

    client.on('data', onData);
    client.once('error', () => {});
}

export async function stopMcRouter(): Promise<void> {
    stopRouterRelay();
    if (!routerServer) {
        routerListeningPort = null;
        return;
    }
    const srv = routerServer;
    routerServer = null;
    routerListeningPort = null;
    await new Promise<void>((resolve) => {
        try {
            srv.close(() => resolve());
        } catch {
            resolve();
        }
    });
}

export async function syncMcRouterFromSettings(): Promise<void> {
    const settings = await getRoutingSettings(true);
    invalidateMcRouterCache();
    if (!settings.routerEnabled) {
        routerLastError = null;
        await stopMcRouter();
        return;
    }
    if (routerServer && routerServer.listening && routerListeningPort === settings.routerPort) {
        if (settings.routerAutoBore) {
            await startRouterRelay(settings.routerPort);
        } else {
            stopRouterRelay();
        }
        return;
    }
    await stopMcRouter();

    const srv = net.createServer((sock) => {
        void handleClientSocket(sock);
    });
    srv.on('error', (err: NodeJS.ErrnoException) => {
        routerLastError =
            err.code === 'EADDRINUSE'
                ? `Port ${settings.routerPort} is already in use (stop the Minecraft server using ${settings.routerPort}, or set Router Port to e.g. 25560 when using Playit/Bore relay).`
                : err.message;
        logger.warn('Minecraft hostname router could not bind', { port: settings.routerPort, err: routerLastError });
        if (routerServer === srv) {
            routerServer = null;
            routerListeningPort = null;
        }
    });

    await new Promise<void>((resolve) => {
        srv.listen(settings.routerPort, '0.0.0.0', () => {
            routerServer = srv;
            routerListeningPort = settings.routerPort;
            routerLastError = null;
            logger.info(`Minecraft Subdomain TCP Router listening on 0.0.0.0:${settings.routerPort}`, {
                baseDomain: settings.baseDomain || '(auto)',
            });
            resolve();
        });
        srv.once('error', () => resolve());
    });

    if (routerServer && routerServer.listening && settings.routerAutoBore) {
        await startRouterRelay(settings.routerPort);
    }
}
