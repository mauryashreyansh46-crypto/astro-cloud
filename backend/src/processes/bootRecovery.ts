import { db } from '../database/connection';
import { callRemoteNode, getNodeForServer, hasActiveAgentTunnel, isRemoteNode } from '../nodes/nodeBridge';
import { logActivity } from '../services/activityService';
import { logger } from '../utils/logger';
import { processManager } from './ServerProcessManager';

export interface AutoRestartConfig {
    enabled: boolean;
    delaySeconds: number;
    autoRecoverOnConnect: boolean;
}

export interface BootCandidateRow {
    id: number;
    uuid: string;
    name: string;
    node_id: number;
    egg_id: number;
    allocation_id: number;
    status: string | null;
    auto_start?: number | boolean | null;
    was_running?: number | boolean | null;
    restart_policy?: string | null;
    memory?: number | null;
    disk?: number | null;
    cpu?: number | null;
    startup?: string | null;
    image?: string | null;
}

const activeNodeRecoveries = new Set<number>();
let localRecoveryRunning = false;
let localBootTimer: NodeJS.Timeout | null = null;
const remoteBootTimers = new Map<number, NodeJS.Timeout>();

export function clampDelaySeconds(raw: unknown): number {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 1) return 6;
    if (n > 60) return 60;
    return n;
}

/**
 * Determines whether a server should be automatically started after a VPS reboot,
 * panel restart, or remote node reconnect.
 */
export function shouldAutoStartOnBoot(row: Pick<BootCandidateRow, 'status' | 'auto_start' | 'was_running' | 'restart_policy'>): boolean {
    if (row.status === 'suspended' || row.status === 'installing') return false;
    const autoStartEnabled = row.auto_start === undefined || row.auto_start === null ? true : Boolean(Number(row.auto_start));
    if (!autoStartEnabled) return false;
    const policy = String(row.restart_policy || 'on-failure').toLowerCase();
    if (policy === 'always') return true;
    return Boolean(Number(row.was_running || 0));
}

export async function getAutoRestartConfig(): Promise<AutoRestartConfig> {
    try {
        const rows = await db.query<{ key: string; value: string }>(
            `SELECT \`key\`, value FROM settings WHERE \`key\` IN (
                'settings:panel:auto_restart_servers',
                'settings:panel:auto_restart_delay_sec',
                'settings:panel:auto_recover_on_connect'
            )`
        );
        const map = new Map(rows.map((r) => [r.key, String(r.value ?? '')]));
        const enabledRaw = map.get('settings:panel:auto_restart_servers') ?? process.env.AUTO_RESTART_SERVERS ?? 'true';
        const delayRaw = map.get('settings:panel:auto_restart_delay_sec') ?? process.env.AUTO_RESTART_DELAY_SEC ?? '6';
        const recoverRaw = map.get('settings:panel:auto_recover_on_connect') ?? 'false';
        return {
            enabled: String(enabledRaw).toLowerCase() !== 'false' && enabledRaw !== '0',
            delaySeconds: clampDelaySeconds(delayRaw),
            autoRecoverOnConnect: String(recoverRaw).toLowerCase() === 'true' || recoverRaw === '1',
        };
    } catch {
        return { enabled: true, delaySeconds: 6, autoRecoverOnConnect: false };
    }
}

export async function markServerDesiredState(serverId: number, shouldBeRunning: boolean): Promise<void> {
    try {
        await db.execute('UPDATE servers SET was_running = ? WHERE id = ?', [shouldBeRunning ? 1 : 0, serverId]);
    } catch {
        // Ignore if column not yet present during pre-009 test fixtures
    }
}

export async function setServerAutoStart(
    serverId: number,
    autoStart: boolean,
    restartPolicy?: 'on-failure' | 'always' | 'never'
): Promise<void> {
    if (restartPolicy) {
        await db.execute('UPDATE servers SET auto_start = ?, restart_policy = ? WHERE id = ?', [
            autoStart ? 1 : 0,
            restartPolicy,
            serverId,
        ]);
    } else {
        await db.execute('UPDATE servers SET auto_start = ? WHERE id = ?', [autoStart ? 1 : 0, serverId]);
    }
}

export async function getBootRecoverySummary(): Promise<{
    config: AutoRestartConfig;
    totalServers: number;
    autoStartEnabledCount: number;
    armedForBootCount: number;
}> {
    const cfg = await getAutoRestartConfig();
    try {
        const rows = await db.query<BootCandidateRow>(
            'SELECT id, status, auto_start, was_running, restart_policy FROM servers'
        );
        return {
            config: cfg,
            totalServers: rows.length,
            autoStartEnabledCount: rows.filter((r) => Boolean(Number(r.auto_start ?? 1))).length,
            armedForBootCount: rows.filter((r) => shouldAutoStartOnBoot(r)).length,
        };
    } catch {
        return { config: cfg, totalServers: 0, autoStartEnabledCount: 0, armedForBootCount: 0 };
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function buildRemoteServerMeta(server: BootCandidateRow): Promise<Record<string, unknown>> {
    const [egg, alloc, vars] = await Promise.all([
        db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]),
        db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]),
        db.query<{ env_variable: string; variable_value: string }>(
            `SELECT ev.env_variable, COALESCE(sv.variable_value, ev.default_value) AS variable_value
             FROM egg_variables ev
             LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
             WHERE ev.egg_id = ?`,
            [server.id, server.egg_id]
        ),
    ]);
    const varMap = new Map(vars.map((v) => [v.env_variable, v.variable_value]));
    return {
        software: egg?.software_type || 'paper',
        mcVersion: varMap.get('MINECRAFT_VERSION') || 'latest',
        jarFile: varMap.get('SERVER_JARFILE') || 'server.jar',
        port: Number(alloc?.port || 25565),
        name: server.name,
        memory: Number(server.memory || 0),
        disk: Number(server.disk || 0),
        cpu: Number(server.cpu || 0),
        startup: server.startup,
        image: server.image || 'java:auto',
    };
}

/**
 * Staggered auto-start for Local Node servers that were running prior to a VPS crash / reboot.
 */
export async function runLocalBootRecovery(): Promise<{ started: string[]; skipped: number }> {
    if (localRecoveryRunning) return { started: [], skipped: 0 };
    localRecoveryRunning = true;
    const started: string[] = [];
    let skipped = 0;

    try {
        const cfg = await getAutoRestartConfig();
        if (!cfg.enabled) {
            return { started, skipped };
        }
        const rows = await db.query<BootCandidateRow>(
            `SELECT s.id, s.uuid, s.name, s.node_id, s.egg_id, s.allocation_id, s.status,
                    s.auto_start, s.was_running, s.restart_policy, s.memory, s.disk, s.cpu, s.startup, s.image
             FROM servers s
             LEFT JOIN nodes n ON n.id = s.node_id
             WHERE n.node_type IS NULL OR n.node_type = 'local'
             ORDER BY s.id ASC`
        );
        const targets = rows.filter((r) => shouldAutoStartOnBoot(r));
        if (targets.length === 0) return { started, skipped };

        logger.info('Boot auto-restart: checking local servers after startup', {
            candidates: targets.length,
            staggerSec: cfg.delaySeconds,
        });

        for (let i = 0; i < targets.length; i++) {
            const srv = targets[i];
            const state = processManager.getState(srv.uuid);
            if (state === 'running' || state === 'starting') {
                skipped++;
                continue;
            }
            try {
                logger.info('Boot auto-restart: starting local server', { id: srv.id, name: srv.name, uuid: srv.uuid });
                void processManager.handlePowerAction(srv.id, 'start').catch((err) => {
                    logger.warn('Boot auto-restart local start error', { name: srv.name, err: (err as Error).message });
                });
                started.push(srv.name);
                await logActivity({
                    event: 'server:power.auto_boot_start',
                    subjectType: 'server',
                    subjectId: srv.id,
                    properties: { reason: 'vps_or_panel_boot_recovery' },
                }).catch(() => {});
                if (i < targets.length - 1) {
                    await sleep(cfg.delaySeconds * 1000);
                }
            } catch (err) {
                logger.warn('Boot auto-restart failed for local server', {
                    id: srv.id,
                    name: srv.name,
                    err: (err as Error).message,
                });
            }
        }
        return { started, skipped };
    } finally {
        localRecoveryRunning = false;
    }
}

/**
 * Staggered auto-start for Remote Node servers right after a remote VPS (`astro-node`) reconnects.
 */
export async function runRemoteNodeBootRecovery(
    nodeId: number,
    nodeName?: string
): Promise<{ started: string[]; skipped: number }> {
    if (activeNodeRecoveries.has(nodeId)) return { started: [], skipped: 0 };
    activeNodeRecoveries.add(nodeId);
    const started: string[] = [];
    let skipped = 0;

    try {
        const cfg = await getAutoRestartConfig();
        if (!cfg.enabled) return { started, skipped };

        const node = await getNodeForServer(nodeId);
        if (!node || !isRemoteNode(node)) return { started, skipped };

        const rows = await db.query<BootCandidateRow>(
            `SELECT id, uuid, name, node_id, egg_id, allocation_id, status,
                    auto_start, was_running, restart_policy, memory, disk, cpu, startup, image
             FROM servers
             WHERE node_id = ?
             ORDER BY id ASC`,
            [nodeId]
        );
        const targets = rows.filter((r) => shouldAutoStartOnBoot(r));
        if (targets.length === 0) return { started, skipped };

        logger.info('Boot auto-restart: checking remote node servers after reconnect', {
            nodeId,
            nodeName: nodeName || node.name,
            candidates: targets.length,
            staggerSec: cfg.delaySeconds,
        });

        for (let i = 0; i < targets.length; i++) {
            const srv = targets[i];
            try {
                const live = await callRemoteNode<{ state?: string }>(
                    node,
                    'GET',
                    `/agent/servers/${srv.uuid}/resources`,
                    undefined,
                    { timeoutMs: 5000 }
                );
                if (live?.state === 'running' || live?.state === 'starting') {
                    skipped++;
                    continue;
                }
                const serverMeta = await buildRemoteServerMeta(srv);
                await callRemoteNode(
                    node,
                    'POST',
                    `/agent/servers/${srv.uuid}/power`,
                    { action: 'start', serverMeta },
                    { timeoutMs: 12_000 }
                );
                started.push(srv.name);
                logger.info('Boot auto-restart: started remote server', {
                    nodeId,
                    nodeName: node.name,
                    name: srv.name,
                    uuid: srv.uuid,
                });
                await logActivity({
                    event: 'server:power.auto_boot_start',
                    subjectType: 'server',
                    subjectId: srv.id,
                    properties: { reason: 'remote_node_reconnect_recovery', nodeId },
                }).catch(() => {});
                if (i < targets.length - 1) {
                    await sleep(cfg.delaySeconds * 1000);
                }
            } catch (err) {
                logger.warn('Boot auto-restart failed for remote server', {
                    nodeId,
                    name: srv.name,
                    err: (err as Error).message,
                });
            }
        }
        return { started, skipped };
    } finally {
        activeNodeRecoveries.delete(nodeId);
    }
}

export async function runAllNodesBootRecovery(): Promise<{ started: string[]; skipped: number }> {
    const localRes = await runLocalBootRecovery();
    const allStarted = [...localRes.started];
    let totalSkipped = localRes.skipped;

    const remoteNodes = await db.query<any>("SELECT id, name, node_type FROM nodes WHERE node_type != 'local'");
    for (const n of remoteNodes) {
        if (!hasActiveAgentTunnel(Number(n.id))) continue;
        const r = await runRemoteNodeBootRecovery(Number(n.id), n.name);
        allStarted.push(...r.started);
        totalSkipped += r.skipped;
    }
    return { started: allStarted, skipped: totalSkipped };
}

export function scheduleLocalBootRecovery(delayMs = 5000): void {
    if (localBootTimer) clearTimeout(localBootTimer);
    localBootTimer = setTimeout(() => {
        localBootTimer = null;
        void runLocalBootRecovery().catch((err) => {
            logger.warn('Scheduled local boot recovery error', { err: (err as Error).message });
        });
    }, delayMs);
    localBootTimer.unref?.();
}

export function scheduleRemoteNodeBootRecovery(nodeId: number, nodeName?: string, delayMs = 4500): void {
    const prev = remoteBootTimers.get(nodeId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
        remoteBootTimers.delete(nodeId);
        void runRemoteNodeBootRecovery(nodeId, nodeName).catch((err) => {
            logger.warn('Scheduled remote node boot recovery error', { nodeId, err: (err as Error).message });
        });
    }, delayMs);
    t.unref?.();
    remoteBootTimers.set(nodeId, t);
}

export function clearBootRecoveryTimers(): void {
    if (localBootTimer) {
        clearTimeout(localBootTimer);
        localBootTimer = null;
    }
    for (const t of remoteBootTimers.values()) clearTimeout(t);
    remoteBootTimers.clear();
}
