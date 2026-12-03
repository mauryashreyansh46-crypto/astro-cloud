import { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config/index';
import { db } from '../database/connection';
import {
    buildNodeWsUrl,
    callRemoteNode,
    getNodeForServer,
    hasActiveAgentTunnel,
    isRemoteNode,
    registerAgentTunnel,
    sendRemoteAgentWsCommand,
    subscribeRemoteAgentConsole,
} from '../nodes/nodeBridge';
import { processManager } from '../processes/ServerProcessManager';
import { logger } from '../utils/logger';

interface WsJwtClaims {
    user_id: number;
    server_uuid: string;
    permissions: string[];
    exp: number;
}

function sendWs(ws: WebSocket, event: string, args: string[] = []): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ event, args }));
}

export function attachWebSocketServer(httpServer: HttpServer): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });
    const agentWss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (request, socket, head) => {
        let reqUrl: URL;
        try {
            reqUrl = new URL(request.url || '/', 'http://localhost');
        } catch {
            socket.destroy();
            return;
        }
        const pathname = reqUrl.pathname;
        if (pathname === '/ws/node-agent') {
            const tokenId = reqUrl.searchParams.get('tokenId') || '';
            const token = reqUrl.searchParams.get('token') || '';
            void db
                .queryOne<{ id: number; name: string }>(
                    "SELECT id, name FROM nodes WHERE daemon_token_id = ? AND daemon_token = ? LIMIT 1",
                    [tokenId, token]
                )
                .then((nodeRow) => {
                    if (!nodeRow) {
                        socket.destroy();
                        return;
                    }
                    agentWss.handleUpgrade(request, socket, head, (ws) => {
                        void db.execute("UPDATE nodes SET last_heartbeat_at = datetime('now') WHERE id = ?", [nodeRow.id]).catch(() => {});
                        registerAgentTunnel(nodeRow.id, ws);
                        logger.info('Remote node reverse tunnel connected', { nodeId: nodeRow.id, name: nodeRow.name });
                    });
                })
                .catch(() => socket.destroy());
            return;
        }
        const match = pathname.match(/^\/ws\/servers\/([a-f0-9-]+)\/?$/i);
        if (!match) {
            socket.destroy();
            return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request, match[1]);
        });
    });

    wss.on('connection', (ws: WebSocket, _req: unknown, serverUuid: string) => {
        let claims: WsJwtClaims | null = null;
        let cachedServer: { id: number; memory: number; node_id: number; refreshedAt: number } | null = null;
        let unsubscribe: (() => void) | null = null;
        let remoteSocket: WebSocket | null = null;
        let expiryTimer: NodeJS.Timeout | null = null;
        const pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.ping();
            }
        }, 25_000);

        const clearTimers = () => {
            clearInterval(pingTimer);
            if (unsubscribe) {
                unsubscribe();
                unsubscribe = null;
            }
            if (remoteSocket) {
                try {
                    remoteSocket.close();
                } catch {
                    // ignore
                }
                remoteSocket = null;
            }
            if (expiryTimer) {
                clearTimeout(expiryTimer);
                expiryTimer = null;
            }
        };

        const getCachedServer = async (forceRefresh = false): Promise<{ id: number; memory: number; node_id: number } | null> => {
            const now = Date.now();
            if (!forceRefresh && cachedServer && now - cachedServer.refreshedAt < 30_000) {
                return cachedServer;
            }
            const row = await db.queryOne<{ id: number; memory: number; node_id: number }>(
                'SELECT id, memory, node_id FROM servers WHERE uuid = ?',
                [serverUuid]
            );
            if (!row) {
                cachedServer = null;
                return null;
            }
            cachedServer = { id: row.id, memory: row.memory, node_id: row.node_id, refreshedAt: now };
            return cachedServer;
        };

        ws.on('close', clearTimers);
        ws.on('error', clearTimers);

        ws.on('message', async (raw) => {
            let msg: { event?: string; args?: unknown[] };
            try {
                msg = JSON.parse(raw.toString());
            } catch {
                return;
            }

            const event = msg.event;
            const arg0 = Array.isArray(msg.args) && msg.args.length > 0 ? String(msg.args[0]) : '';

            if (event === 'auth') {
                try {
                    const decoded = jwt.verify(arg0, config.jwtSecret) as WsJwtClaims;
                    if (decoded.server_uuid !== serverUuid) {
                        sendWs(ws, 'jwt error', ['jwt: server mismatch']);
                        return;
                    }
                    const server = await db.queryOne<{ id: number; status: string | null; memory: number; node_id: number }>(
                        'SELECT id, status, memory, node_id FROM servers WHERE uuid = ?',
                        [serverUuid]
                    );
                    if (!server) {
                        sendWs(ws, 'jwt error', ['jwt: server not found']);
                        ws.close(4404);
                        return;
                    }
                    if (server.status === 'suspended') {
                        ws.close(4409, 'Server suspended');
                        return;
                    }

                    claims = decoded;
                    cachedServer = { id: server.id, memory: server.memory, node_id: server.node_id, refreshedAt: Date.now() };
                    sendWs(ws, 'auth success');

                    const node = await getNodeForServer(server.node_id);
                    if (isRemoteNode(node)) {
                        if (hasActiveAgentTunnel(node!.id)) {
                            if (unsubscribe) unsubscribe();
                            unsubscribe = subscribeRemoteAgentConsole(node!.id, serverUuid, (ev, data) => {
                                sendWs(ws, ev, data ? [data] : []);
                            });
                        } else {
                            const agentWsUrl = `${buildNodeWsUrl(node!, serverUuid)}?token=${encodeURIComponent(
                                `${node!.daemon_token_id}.${node!.daemon_token}`
                            )}`;
                            remoteSocket = new WebSocket(agentWsUrl, { handshakeTimeout: 4000 });
                            remoteSocket.on('message', (data) => {
                                if (ws.readyState === WebSocket.OPEN) {
                                    ws.send(data.toString());
                                }
                            });
                            remoteSocket.on('error', (err) => {
                                sendWs(ws, 'daemon error', [`Remote node stream error: ${err.message}`]);
                            });
                        }
                    } else {
                        // Subscribe to live local server events
                        if (unsubscribe) unsubscribe();
                        unsubscribe = processManager.subscribe(serverUuid, (ev, data) => {
                            sendWs(ws, ev, data ? [data] : []);
                        });

                        // Send current power state immediately
                        sendWs(ws, 'status', [processManager.getState(serverUuid)]);
                    }

                    // Schedule token expiring / expired alerts
                    if (expiryTimer) clearTimeout(expiryTimer);
                    const msLeft = decoded.exp * 1000 - Date.now();
                    if (msLeft > 180_000) {
                        expiryTimer = setTimeout(() => sendWs(ws, 'token expiring'), msLeft - 180_000);
                    }
                } catch (err) {
                    sendWs(ws, 'jwt error', [`jwt: ${(err as Error).message}`]);
                }
                return;
            }

            if (!claims) {
                sendWs(ws, 'jwt error', ['jwt: not authenticated']);
                return;
            }

            const hasPerm = (perm: string) =>
                claims!.permissions.includes('*') || claims!.permissions.includes(perm);

            if (event === 'send logs') {
                if (remoteSocket) return;
                const logs = processManager.getLogs(serverUuid);
                for (const line of logs) {
                    sendWs(ws, 'console output', [line]);
                }
                return;
            }

            if (event === 'send stats') {
                const server = await getCachedServer(false);
                if (!server) return;
                const node = await getNodeForServer(server.node_id);
                if (isRemoteNode(node)) {
                    try {
                        const stats = await callRemoteNode(node!, 'GET', `/agent/servers/${serverUuid}/resources`);
                        sendWs(ws, 'stats', [JSON.stringify(stats)]);
                    } catch {
                        // ignore transient remote stats fetch failure
                    }
                    return;
                }
                const stats = await processManager.getStats(server.id, serverUuid, server.memory);
                sendWs(ws, 'stats', [JSON.stringify(stats)]);
                return;
            }

            if (event === 'set state') {
                const signal = arg0 as 'start' | 'stop' | 'restart' | 'kill';
                const permMap: Record<string, string> = {
                    start: 'control.start',
                    stop: 'control.stop',
                    kill: 'control.stop',
                    restart: 'control.restart',
                };
                const required = permMap[signal];
                if (!required || !hasPerm(required)) {
                    sendWs(ws, 'daemon error', ['You do not have permission to perform this power action.']);
                    return;
                }
                const server = await getCachedServer(true);
                if (!server) return;
                try {
                    const node = await getNodeForServer(server.node_id);
                    if (isRemoteNode(node)) {
                        const fullServer = await db.queryOne<any>(
                            `SELECT s.*, e.software_type, a.port AS primary_port
                             FROM servers s
                             JOIN eggs e ON e.id = s.egg_id
                             LEFT JOIN allocations a ON a.id = s.allocation_id
                             WHERE s.id = ?`,
                            [server.id]
                        );
                        await callRemoteNode(node!, 'POST', `/agent/servers/${serverUuid}/power`, {
                            action: signal,
                            serverMeta: {
                                software: fullServer?.software_type || 'paper',
                                mcVersion: 'latest',
                                jarFile: 'server.jar',
                                port: fullServer?.primary_port || 25565,
                                name: fullServer?.name || 'Astro Cloud Server',
                                memory: fullServer?.memory || 0,
                                startup: fullServer?.startup,
                            },
                        });
                    } else {
                        await processManager.handlePowerAction(server.id, signal);
                    }
                } catch (err) {
                    sendWs(ws, 'daemon error', [(err as Error).message]);
                }
                return;
            }

            if (event === 'send command') {
                if (!hasPerm('control.console')) {
                    sendWs(ws, 'daemon error', ['You do not have permission to send console commands.']);
                    return;
                }
                if (remoteSocket && remoteSocket.readyState === WebSocket.OPEN) {
                    remoteSocket.send(JSON.stringify({ event: 'send command', args: [arg0] }));
                    return;
                }
                const cmdSrv = await getCachedServer(false);
                if (cmdSrv) {
                    const cmdNode = await getNodeForServer(cmdSrv.node_id);
                    if (isRemoteNode(cmdNode) && sendRemoteAgentWsCommand(cmdNode!.id, serverUuid, arg0)) {
                        return;
                    }
                }
                try {
                    processManager.sendCommand(serverUuid, arg0);
                } catch (err) {
                    sendWs(ws, 'daemon error', [(err as Error).message]);
                }
            }
        });
    });

    logger.info('WebSocket console/stats server attached at /ws/servers/:uuid');
    return wss;
}
