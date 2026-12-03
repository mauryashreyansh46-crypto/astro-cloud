import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { db } from '../database/connection';
import { ingestMinekubeLogLine } from '../minecraft/minekub';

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
    const portSuffix = (scheme === 'https' && node.daemonListen === 443) || (scheme === 'http' && node.daemonListen === 80)
        ? ''
        : `:${node.daemonListen}`;
    return `${scheme}://${host}${portSuffix}`;
}

export function buildNodeWsUrl(node: NodeRecord, serverUuid: string): string {
    const wsScheme = node.scheme === 'https' ? 'wss' : 'ws';
    const host = node.fqdn.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    return `${wsScheme}://${host}:${node.daemonListen}/agent/ws/servers/${encodeURIComponent(serverUuid)}`;
}

const connectedAgents = new Map<number, WebSocket>();
const pendingRpc = new Map<string, { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
const agentConsoleSubs = new Map<string, Set<(event: string, data?: string) => void>>();

export function hasActiveAgentTunnel(nodeId: number): boolean {
    const ws = connectedAgents.get(nodeId);
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

export function registerAgentTunnel(nodeId: number, ws: WebSocket): void {
    const prev = connectedAgents.get(nodeId);
    if (prev && prev !== ws) {
        try { prev.close(); } catch {}
    }
    connectedAgents.set(nodeId, ws);

    ws.on('message', (raw) => {
        let msg: any;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg.type === 'rpc_res' && msg.id) {
            const pending = pendingRpc.get(String(msg.id));
            if (!pending) return;
            clearTimeout(pending.timer);
            pendingRpc.delete(String(msg.id));
            if (msg.status >= 400) {
                pending.reject(new Error(typeof msg.body === 'string' ? msg.body : JSON.stringify(msg.body)));
            } else {
                pending.resolve(msg.body);
            }
        } else if (msg.type === 'ws_event' && msg.uuid) {
            if (msg.event === 'console output' && msg.data) {
                ingestMinekubeLogLine(String(msg.uuid), String(msg.data));
            }
            const subs = agentConsoleSubs.get(String(msg.uuid));
            if (subs) {
                for (const cb of subs) cb(String(msg.event), msg.data !== undefined ? String(msg.data) : undefined);
            }
        }
    });

    ws.on('close', () => {
        if (connectedAgents.get(nodeId) === ws) {
            connectedAgents.delete(nodeId);
        }
    });
}

export function subscribeRemoteAgentConsole(
    nodeId: number,
    serverUuid: string,
    cb: (event: string, data?: string) => void
): () => void {
    let set = agentConsoleSubs.get(serverUuid);
    if (!set) {
        set = new Set();
        agentConsoleSubs.set(serverUuid, set);
    }
    set.add(cb);
    const ws = connectedAgents.get(nodeId);
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ws_sub', uuid: serverUuid }));
    }
    return () => {
        const s = agentConsoleSubs.get(serverUuid);
        if (!s) return;
        s.delete(cb);
        if (s.size === 0) agentConsoleSubs.delete(serverUuid);
    };
}

export function sendRemoteAgentWsCommand(nodeId: number, serverUuid: string, command: string): boolean {
    const ws = connectedAgents.get(nodeId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify({ type: 'ws_cmd', uuid: serverUuid, command }));
    return true;
}

export async function callRemoteNode<T = any>(
    node: NodeRecord,
    method: string,
    agentPath: string,
    body?: unknown
): Promise<T> {
    const tunnelWs = connectedAgents.get(node.id);
    if (tunnelWs && tunnelWs.readyState === WebSocket.OPEN) {
        const id = randomUUID();
        return await new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                pendingRpc.delete(id);
                reject(new Error(`Remote node "${node.name}" tunnel RPC timeout`));
            }, 8000);
            pendingRpc.set(id, { resolve, reject, timer });
            tunnelWs.send(JSON.stringify({ type: 'rpc', id, method, path: agentPath, body }));
        });
    }

    const baseUrl = buildNodeBaseUrl(node);
    const url = `${baseUrl}${agentPath.startsWith('/') ? agentPath : `/${agentPath}`}`;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${node.daemon_token_id}.${node.daemon_token}`,
        Accept: 'application/json',
    };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(4000) };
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
