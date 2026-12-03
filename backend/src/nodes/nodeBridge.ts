import { db } from '../database/connection';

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

export async function callRemoteNode<T = any>(
    node: NodeRecord,
    method: string,
    agentPath: string,
    body?: unknown
): Promise<T> {
    const baseUrl = buildNodeBaseUrl(node);
    const url = `${baseUrl}${agentPath.startsWith('/') ? agentPath : `/${agentPath}`}`;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${node.daemon_token_id}.${node.daemon_token}`,
        Accept: 'application/json',
    };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(5000) };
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
