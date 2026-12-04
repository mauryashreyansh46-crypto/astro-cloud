import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { db } from '../database/connection';
import { ingestMinekubeLogLine } from '../minecraft/minekub';
import { logger } from '../utils/logger';

export interface NodeRecord {
    id: number;
    uuid: string;
    name: string;
    fqdn: string;
    scheme: string;
    daemonListen: number;
    daemon_token_id: string;
    daemon_token: string;
    node_type?: string;
    last_heartbeat_at?: string | null;
    agent_version?: string | null;
    system_info?: string | null;
}

export async function getNodeForServer(nodeId: number): Promise<NodeRecord | null> {
    return (await db.queryOne<NodeRecord>('SELECT * FROM nodes WHERE id = ?', [nodeId])) || null;
}

export function isRemoteNode(node: NodeRecord | null | undefined): boolean {
    if (!node) return false;
    return node.id !== 1 && node.node_type === 'remote';
}

export function buildNodeBaseUrl(node: NodeRecord): string {
    const scheme = node.scheme === 'https' ? 'https' : 'http';
    const host = node.fqdn.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const portSuffix =
        (scheme === 'https' && node.daemonListen === 443) || (scheme === 'http' && node.daemonListen === 80)
            ? ''
            : `:${node.daemonListen}`;
    return `${scheme}://${host}${portSuffix}`;
}

export function buildNodeWsUrl(node: NodeRecord, serverUuid: string): string {
    const wsScheme = node.scheme === 'https' ? 'wss' : 'ws';
    const host = node.fqdn.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    return `${wsScheme}://${host}:${node.daemonListen}/agent/ws/servers/${encodeURIComponent(serverUuid)}`;
}

interface PendingRpcEntry {
    nodeId: number;
    resolve: (val: any) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}

const connectedAgents = new Map<number, WebSocket>();
const pendingRpc = new Map<string, PendingRpcEntry>();
const agentConsoleSubs = new Map<string, { nodeId: number; callbacks: Set<(event: string, data?: string) => void> }>();

export function hasActiveAgentTunnel(nodeId: number): boolean {
    const ws = connectedAgents.get(nodeId);
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

export function registerAgentTunnel(nodeId: number, ws: WebSocket): void {
    const prev = connectedAgents.get(nodeId);
    if (prev && prev !== ws) {
        try { prev.terminate(); } catch {}
    }
    connectedAgents.set(nodeId, ws);

    // Keepalive ping/pong so silent NAT drops between VPS-1 and VPS-2 are detected within 35s
    let isAlive = true;
    ws.on('pong', () => {
        isAlive = true;
        void db.execute('UPDATE nodes SET last_heartbeat_at = CURRENT_TIMESTAMP WHERE id = ?', [nodeId]).catch(() => {});
    });
    const pingInterval = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) {
            clearInterval(pingInterval);
            return;
        }
        if (!isAlive) {
            logger.warn('Remote node tunnel missed heartbeat pong; closing zombie socket', { nodeId });
            clearInterval(pingInterval);
            try { ws.terminate(); } catch {}
            return;
        }
        isAlive = false;
        try { ws.ping(); } catch {}
    }, 20_000);
    pingInterval.unref?.();

    // Automatically re-subscribe active console viewers after a node reconnects!
    for (const [uuid, sub] of agentConsoleSubs.entries()) {
        if (sub.nodeId === nodeId && sub.callbacks.size > 0) {
            try {
                ws.send(JSON.stringify({ type: 'ws_sub', uuid }));
            } catch {
                // ignore
            }
        }
    }

    ws.on('message', (raw) => {
        isAlive = true;
        let msg: any;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }
        if (msg.type === 'rpc_res' && msg.id) {
            const pending = pendingRpc.get(String(msg.id));
            if (!pending) return;
            clearTimeout(pending.timer);
            pendingRpc.delete(String(msg.id));
            if (msg.status >= 400) {
                const detail =
                    typeof msg.body === 'object' && msg.body?.error
                        ? String(msg.body.error)
                        : typeof msg.body === 'string'
                          ? msg.body
                          : JSON.stringify(msg.body);
                pending.reject(new Error(detail || `Remote node returned HTTP ${msg.status}`));
            } else {
                pending.resolve(msg.body);
            }
        } else if (msg.type === 'ws_event' && msg.uuid) {
            const uuid = String(msg.uuid);
            if (msg.event === 'console output' && msg.data) {
                ingestMinekubeLogLine(uuid, String(msg.data));
            }
            const sub = agentConsoleSubs.get(uuid);
            if (sub) {
                for (const cb of sub.callbacks) {
                    cb(String(msg.event), msg.data !== undefined ? String(msg.data) : undefined);
                }
            }
        } else if (msg.type === 'heartbeat') {
            const sysJson = msg.system ? JSON.stringify(msg.system) : null;
            void db
                .execute(
                    'UPDATE nodes SET last_heartbeat_at = CURRENT_TIMESTAMP, agent_version = COALESCE(?, agent_version), system_info = COALESCE(?, system_info) WHERE id = ?',
                    [msg.agentVersion || null, sysJson, nodeId]
                )
                .catch(() => {});
        }
    });

    const cleanup = () => {
        clearInterval(pingInterval);
        if (connectedAgents.get(nodeId) === ws) {
            connectedAgents.delete(nodeId);
        }
        // Fail fast all in-flight RPCs targeting this disconnected socket instead of waiting for timeout
        for (const [id, p] of pendingRpc.entries()) {
            if (p.nodeId === nodeId) {
                clearTimeout(p.timer);
                pendingRpc.delete(id);
                p.reject(new Error('Remote node tunnel disconnected during request.'));
            }
        }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
}

export function subscribeRemoteAgentConsole(
    nodeId: number,
    serverUuid: string,
    cb: (event: string, data?: string) => void
): () => void {
    let entry = agentConsoleSubs.get(serverUuid);
    if (!entry) {
        entry = { nodeId, callbacks: new Set() };
        agentConsoleSubs.set(serverUuid, entry);
    } else {
        entry.nodeId = nodeId;
    }
    entry.callbacks.add(cb);

    const ws = connectedAgents.get(nodeId);
    if (ws && ws.readyState === WebSocket.OPEN) {
        try {
            ws.send(JSON.stringify({ type: 'ws_sub', uuid: serverUuid }));
        } catch {
            // ignore
        }
    }

    return () => {
        const current = agentConsoleSubs.get(serverUuid);
        if (!current) return;
        current.callbacks.delete(cb);
        if (current.callbacks.size === 0) {
            agentConsoleSubs.delete(serverUuid);
            // Send ws_unsub so remote astro-node stops streaming unused console traffic!
            const activeWs = connectedAgents.get(nodeId);
            if (activeWs && activeWs.readyState === WebSocket.OPEN) {
                try {
                    activeWs.send(JSON.stringify({ type: 'ws_unsub', uuid: serverUuid }));
                } catch {
                    // ignore
                }
            }
        }
    };
}

export function sendRemoteAgentWsCommand(nodeId: number, serverUuid: string, command: string): boolean {
    const ws = connectedAgents.get(nodeId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
        ws.send(JSON.stringify({ type: 'ws_cmd', uuid: serverUuid, command }));
        return true;
    } catch {
        return false;
    }
}

export function disconnectAgentTunnel(nodeId: number): void {
    const ws = connectedAgents.get(nodeId);
    if (ws) {
        try { ws.close(4001, 'Token rotated or node removed'); } catch {}
        connectedAgents.delete(nodeId);
    }
}

export interface RemoteCallOptions {
    timeoutMs?: number;
}

/**
 * Automatically selects generous timeouts for heavy remote operations (software install,
 * plugin install, Minekube install, backups, archives, URL pulls, uploads).
 */
function inferTimeoutMs(method: string, agentPath: string, override?: number): number {
    if (override && override > 0) return override;
    if (method === 'GET' && /\/(resources|health|online-mode|motd)$/.test(agentPath)) return 10_000;
    if (/\/(install|software|plugins|backups|compress|decompress|pull|upload|download|minekube|bore|reinstall)/.test(agentPath)) {
        return 120_000;
    }
    if (/\/power/.test(agentPath)) return 35_000;
    return 18_000;
}

export async function callRemoteNode<T = any>(
    node: NodeRecord,
    method: string,
    agentPath: string,
    body?: unknown,
    opts?: RemoteCallOptions
): Promise<T> {
    const timeoutMs = inferTimeoutMs(method, agentPath, opts?.timeoutMs);
    const tunnelWs = connectedAgents.get(node.id);
    if (tunnelWs && tunnelWs.readyState === WebSocket.OPEN) {
        const id = randomUUID();
        return await new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                pendingRpc.delete(id);
                reject(new Error(`Remote node "${node.name}" tunnel RPC timeout (${Math.round(timeoutMs / 1000)}s)`));
            }, timeoutMs);
            pendingRpc.set(id, { nodeId: node.id, resolve, reject, timer });
            try {
                tunnelWs.send(JSON.stringify({ type: 'rpc', id, method, path: agentPath, body }));
            } catch (err) {
                clearTimeout(timer);
                pendingRpc.delete(id);
                reject(err as Error);
            }
        });
    }

    const baseUrl = buildNodeBaseUrl(node);
    const url = `${baseUrl}${agentPath.startsWith('/') ? agentPath : `/${agentPath}`}`;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${node.daemon_token_id}.${node.daemon_token}`,
        Accept: 'application/json',
    };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 120_000)) };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        if (typeof body === 'string') {
            headers['Content-Type'] = 'text/plain; charset=utf-8';
            init.body = body;
        } else {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
    }
    const res = await fetch(url, init);
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Remote node "${node.name}" error (${res.status}): ${errText || res.statusText}`);
    }
    if (res.status === 204) return undefined as T;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
        return (await res.json()) as T;
    }
    return (await res.text()) as unknown as T;
}
