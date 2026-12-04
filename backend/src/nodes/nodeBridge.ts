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
const remoteBoreEndpoints = new Map<string, string>();

export function getRemoteBoreEndpoint(serverUuid: string): string | null {
    return remoteBoreEndpoints.get(serverUuid) || null;
}

export function setRemoteBoreEndpoint(serverUuid: string, endpoint: string | null): void {
    if (endpoint) remoteBoreEndpoints.set(serverUuid, endpoint);
    else remoteBoreEndpoints.delete(serverUuid);
}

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

    // Keepalive ping/pong: tolerate up to 3 missed pongs (60s) so heavy world-gen CPU spikes on 1-2 vCPU VPSes never drop the tunnel!
    let missedPongs = 0;
    ws.on('pong', () => {
        missedPongs = 0;
        directNodeUnreachableUntil.delete(nodeId);
        void db.execute('UPDATE nodes SET last_heartbeat_at = CURRENT_TIMESTAMP WHERE id = ?', [nodeId]).catch(() => {});
    });
    const pingInterval = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) {
            clearInterval(pingInterval);
            return;
        }
        if (missedPongs >= 3) {
            logger.warn('Remote node tunnel missed 3 consecutive heartbeat pongs (60s); closing zombie socket', { nodeId });
            clearInterval(pingInterval);
            try { ws.terminate(); } catch {}
            return;
        }
        missedPongs++;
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
        missedPongs = 0;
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
                const lineStr = String(msg.data);
                ingestMinekubeLogLine(uuid, lineStr);
                const boreM = lineStr.match(/\b(bore\.pub:\d{2,5})\b/i);
                if (boreM) remoteBoreEndpoints.set(uuid, boreM[1].toLowerCase());
            } else if (msg.event === 'status') {
                resourceCache.delete(`${nodeId}:${uuid}`);
                if (msg.data === 'offline') {
                    remoteBoreEndpoints.delete(uuid);
                }
            }
            const sub = agentConsoleSubs.get(uuid);
            if (sub) {
                for (const cb of sub.callbacks) {
                    cb(String(msg.event), msg.data !== undefined ? String(msg.data) : undefined);
                }
            }
        } else if (msg.type === 'minekube_endpoint' && msg.uuid) {
            const uuid = String(msg.uuid);
            resourceCache.delete(`${nodeId}:${uuid}`);
            if ('boreEndpoint' in msg) {
                const be = typeof msg.boreEndpoint === 'string' && msg.boreEndpoint.trim() ? msg.boreEndpoint.trim().toLowerCase() : null;
                setRemoteBoreEndpoint(uuid, be);
            }
        } else if (msg.type === 'tcp_opened' && msg.sid) {
            const st = remoteTcpStreams.get(String(msg.sid));
            if (st) {
                if (msg.ok) {
                    st.resolveOpen?.();
                } else {
                    remoteTcpStreams.delete(String(msg.sid));
                    st.rejectOpen?.(new Error(String(msg.error || 'Remote server port unreachable')));
                }
            }
        } else if (msg.type === 'tcp_data' && msg.sid && typeof msg.b64 === 'string') {
            const st = remoteTcpStreams.get(String(msg.sid));
            if (st) {
                try {
                    const buf = Buffer.from(msg.b64, 'base64');
                    for (const cb of st.dataCbs) cb(buf);
                } catch {}
            }
        } else if (msg.type === 'tcp_close' && msg.sid) {
            const st = remoteTcpStreams.get(String(msg.sid));
            if (st) {
                remoteTcpStreams.delete(String(msg.sid));
                st.rejectOpen?.(new Error('Remote TCP stream closed'));
                for (const cb of st.closeCbs) cb();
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
        // Close any proxied Minecraft TCP streams over this tunnel
        for (const [sid, st] of remoteTcpStreams.entries()) {
            if (st.nodeId === nodeId) {
                remoteTcpStreams.delete(sid);
                st.rejectOpen?.(new Error('Remote node tunnel disconnected.'));
                for (const cb of st.closeCbs) cb();
            }
        }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
}

interface RemoteTcpEntry {
    nodeId: number;
    dataCbs: Set<(buf: Buffer) => void>;
    closeCbs: Set<() => void>;
    resolveOpen?: () => void;
    rejectOpen?: (err: Error) => void;
}
const remoteTcpStreams = new Map<string, RemoteTcpEntry>();

/**
 * Opens a multiplexed raw TCP tunnel to `127.0.0.1:<targetPort>` on a connected
 * NAT/CGNAT remote node (`astro-node`) over the existing reverse WebSocket tunnel.
 * Powers `hellsmp.<baseDomain>` hostname routing to remote worker nodes with ZERO open ports!
 */
export async function openRemoteTcpStream(
    nodeId: number,
    targetPort: number,
    initialBytes?: Buffer
): Promise<{
    write: (buf: Buffer) => void;
    close: () => void;
    onData: (cb: (buf: Buffer) => void) => void;
    onClose: (cb: () => void) => void;
}> {
    const ws = connectedAgents.get(nodeId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        throw new Error('Remote node reverse tunnel is offline');
    }
    const sid = randomUUID();
    const entry: RemoteTcpEntry = {
        nodeId,
        dataCbs: new Set(),
        closeCbs: new Set(),
    };
    remoteTcpStreams.set(sid, entry);

    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            remoteTcpStreams.delete(sid);
            try { ws.send(JSON.stringify({ type: 'tcp_close', sid })); } catch {}
            reject(new Error('Timed out connecting to remote Minecraft server'));
        }, 6_000);
        entry.resolveOpen = () => {
            clearTimeout(timer);
            entry.resolveOpen = undefined;
            entry.rejectOpen = undefined;
            resolve();
        };
        entry.rejectOpen = (err: Error) => {
            clearTimeout(timer);
            entry.resolveOpen = undefined;
            entry.rejectOpen = undefined;
            reject(err);
        };
        try {
            ws.send(
                JSON.stringify({
                    type: 'tcp_open',
                    sid,
                    port: targetPort,
                    b64: initialBytes && initialBytes.length > 0 ? initialBytes.toString('base64') : undefined,
                })
            );
        } catch (err) {
            clearTimeout(timer);
            remoteTcpStreams.delete(sid);
            reject(err as Error);
        }
    });

    let closed = false;
    return {
        write: (buf: Buffer) => {
            if (closed || ws.readyState !== WebSocket.OPEN) return;
            try {
                ws.send(JSON.stringify({ type: 'tcp_data', sid, b64: buf.toString('base64') }));
            } catch {
                closed = true;
            }
        },
        close: () => {
            if (closed) return;
            closed = true;
            remoteTcpStreams.delete(sid);
            if (ws.readyState === WebSocket.OPEN) {
                try { ws.send(JSON.stringify({ type: 'tcp_close', sid })); } catch {}
            }
        },
        onData: (cb) => entry.dataCbs.add(cb),
        onClose: (cb) => entry.closeCbs.add(cb),
    };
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

// Micro-cache for bursty GET /resources polling (4s TTL) so Dashboard + Discord bot + WS don't hammer remote nodes
const resourceCache = new Map<string, { value: any; expiresAt: number }>();
// Negative reachability cache for direct-HTTP fallback when a remote node has NO active WS tunnel (prevents 10s blackhole hangs on NAT IPs!)
const directNodeUnreachableUntil = new Map<number, number>();
const RESOURCE_CACHE_TTL_MS = 4_000;
const DIRECT_UNREACHABLE_TTL_MS = 12_000;

export function invalidateRemoteResourceCache(nodeId: number, serverUuid?: string): void {
    if (serverUuid) {
        resourceCache.delete(`${nodeId}:${serverUuid}`);
        return;
    }
    const prefix = `${nodeId}:`;
    for (const k of resourceCache.keys()) {
        if (k.startsWith(prefix)) resourceCache.delete(k);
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
    if (method === 'GET' && /\/(resources|health|online-mode|motd)$/.test(agentPath)) return 6_000;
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
    const resMatch = method === 'GET' ? agentPath.match(/^\/agent\/servers\/([^/?]+)\/resources$/) : null;
    const cacheKey = resMatch ? `${node.id}:${resMatch[1]}` : null;
    if (cacheKey) {
        const hit = resourceCache.get(cacheKey);
        if (hit && hit.expiresAt > Date.now()) {
            return hit.value as T;
        }
    }
    // Invalidate resource cache immediately on power or online-mode mutations
    if (method === 'POST' || method === 'DELETE') {
        const mutMatch = agentPath.match(/^\/agent\/servers\/([^/?]+)\/(power|online-mode|minekube|bore)/);
        if (mutMatch) resourceCache.delete(`${node.id}:${mutMatch[1]}`);
    }

    const timeoutMs = inferTimeoutMs(method, agentPath, opts?.timeoutMs);
    const tunnelWs = connectedAgents.get(node.id);
    if (tunnelWs && tunnelWs.readyState === WebSocket.OPEN) {
        directNodeUnreachableUntil.delete(node.id);
        const id = randomUUID();
        const result = await new Promise<T>((resolve, reject) => {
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
        if (cacheKey) {
            resourceCache.set(cacheKey, { value: result, expiresAt: Date.now() + RESOURCE_CACHE_TTL_MS });
        }
        return result;
    }

    // No WS tunnel attached — fast-fail repeated resource polls if this direct address just timed out
    if (cacheKey) {
        const blockedUntil = directNodeUnreachableUntil.get(node.id) || 0;
        if (blockedUntil > Date.now()) {
            throw new Error(`Remote node "${node.name}" offline (awaiting WS tunnel reconnect)`);
        }
    }

    const effectiveDirectTimeout = cacheKey ? Math.min(timeoutMs, 2_800) : Math.min(timeoutMs, 120_000);
    const baseUrl = buildNodeBaseUrl(node);
    const url = `${baseUrl}${agentPath.startsWith('/') ? agentPath : `/${agentPath}`}`;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${node.daemon_token_id}.${node.daemon_token}`,
        Accept: 'application/json',
    };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(effectiveDirectTimeout) };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        if (typeof body === 'string') {
            headers['Content-Type'] = 'text/plain; charset=utf-8';
            init.body = body;
        } else {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
    }
    let res: globalThis.Response;
    try {
        res = await fetch(url, init);
    } catch (err) {
        directNodeUnreachableUntil.set(node.id, Date.now() + DIRECT_UNREACHABLE_TTL_MS);
        throw err;
    }
    directNodeUnreachableUntil.delete(node.id);
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Remote node "${node.name}" error (${res.status}): ${errText || res.statusText}`);
    }
    if (res.status === 204) return undefined as T;
    const ct = res.headers.get('content-type') || '';
    const out = ct.includes('application/json') ? ((await res.json()) as T) : ((await res.text()) as unknown as T);
    if (cacheKey) {
        resourceCache.set(cacheKey, { value: out, expiresAt: Date.now() + RESOURCE_CACHE_TTL_MS });
    }
    return out;
}
