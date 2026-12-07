import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Request, Response, Router } from 'express';
import jwt from 'jsonwebtoken';
import {
    createServerBackup,
    deleteServerBackup,
    resolveBackupArchivePath,
    restoreServerBackup,
    sanitizeBackupDownloadFilename,
} from '../backups/backupManager';
import { sanitizeSubuserPermissions, SYSTEM_PERMISSIONS } from '../auth/permissions';
import { config } from '../config/index';
import { db } from '../database/connection';
import * as fileManager from '../files/fileManager';
import { PathTraversalError } from '../files/pathSafety';
import { markServerDesiredState, setServerAutoStart } from '../processes/bootRecovery';
import { getMcRouterStatus, invalidateMcRouterCache } from '../network/mcSubdomainRouter';
import { computeServerCustomDomainTarget, getActivePlayDomainMeta } from '../network/playDomains';
import {
    checkCustomDomainAvailable,
    checkServerIdentityAvailable,
    deleteCloudflareSrvRecord,
    formatSubdomainFqdn,
    getRoutingSettings,
    parseHostAndPort,
    slugifySubdomain,
    syncCloudflareSrvRecord,
    verifyDomainDns,
} from '../network/subdomains';
import { formatApiError, getRequestHost, isHttpsRequest, parseSqlTimestampMs, requireAuth, requireServerAccess, sha256Hex } from '../middleware/auth';
import {
    getLiveServerNetworkHints,
    getMinekubeDiagnostics,
    getMinekubeStatus,
    removeMinekubeConnect,
    saveCustomDomain,
    startCrackedBoreTunnel,
    startServerCfTunnel,
    stopCrackedBoreTunnel,
    stopServerCfTunnel,
} from '../minecraft/minekub';
import { installModrinthProject, searchModrinthProjects } from '../minecraft/modrinth';
import { playerManager } from '../minecraft/playerManager';
import { fetchVersionsForSoftware, installMinecraftServer, SOFTWARE_DEFINITIONS, SupportedSoftware } from '../minecraft/software';
import { callRemoteNode, getNodeForServer, getRemoteBoreEndpoint, hasActiveAgentTunnel, isRemoteNode, setRemoteBoreEndpoint } from '../nodes/nodeBridge';
import { processManager } from '../processes/ServerProcessManager';
import { executeSchedule } from '../scheduler/schedulerEngine';
import { logActivity } from '../services/activityService';
import { getNextCronDate, validateCron } from '../utils/cron';
import { logger } from '../utils/logger';
import { safeFetchBuffer, sanitizeJarFilename } from '../utils/networkSafety';
import { validateEggVariableValue } from '../utils/startup';
import { buildTotpUri, generateRecoveryTokens, generateTotpSecret, verifyTotpCode } from '../utils/totp';
import {
    paginateList,
    transformAccount,
    transformActivityLog,
    transformAllocation,
    transformApiKey,
    transformBackup,
    transformDatabase,
    transformEggVariable,
    transformFileObject,
    transformSchedule,
    transformServer,
    transformSshKey,
    transformSubuser,
    transformTask,
} from './transformers';

const router = Router();

router.use(requireAuth);

async function loadServerRelations(serverId: number, eggId: number) {
    const [allocations, variables] = await Promise.all([
        db.query<any>('SELECT * FROM allocations WHERE server_id = ? ORDER BY id ASC', [serverId]),
        db.query<any>(
            `SELECT ev.*, COALESCE(sv.variable_value, ev.default_value) AS server_value
             FROM egg_variables ev
             LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
             WHERE ev.egg_id = ?
             ORDER BY ev.id ASC`,
            [serverId, eggId]
        ),
    ]);
    return { allocations, variables };
}

async function loadBatchServerRelations(servers: any[]): Promise<Map<number, { allocations: any[]; variables: any[] }>> {
    const result = new Map<number, { allocations: any[]; variables: any[] }>();
    if (servers.length === 0) return result;

    const serverIds = Array.from(new Set(servers.map((s) => Number(s.id))));
    const eggIds = Array.from(new Set(servers.map((s) => Number(s.egg_id))));
    const sPlaceholders = serverIds.map(() => '?').join(', ');
    const ePlaceholders = eggIds.map(() => '?').join(', ');

    const [allocRows, eggVarRows, serverVarRows] = await Promise.all([
        db.query<any>(`SELECT * FROM allocations WHERE server_id IN (${sPlaceholders}) ORDER BY id ASC`, serverIds),
        db.query<any>(`SELECT * FROM egg_variables WHERE egg_id IN (${ePlaceholders}) ORDER BY id ASC`, eggIds),
        db.query<any>(`SELECT * FROM server_variables WHERE server_id IN (${sPlaceholders})`, serverIds),
    ]);

    const allocsByServer = new Map<number, any[]>();
    for (const a of allocRows) {
        const sid = Number(a.server_id);
        const list = allocsByServer.get(sid) || [];
        list.push(a);
        allocsByServer.set(sid, list);
    }

    const varsByEgg = new Map<number, any[]>();
    for (const ev of eggVarRows) {
        const eid = Number(ev.egg_id);
        const list = varsByEgg.get(eid) || [];
        list.push(ev);
        varsByEgg.set(eid, list);
    }

    const overridesByServer = new Map<number, Map<number, string>>();
    for (const sv of serverVarRows) {
        const sid = Number(sv.server_id);
        let map = overridesByServer.get(sid);
        if (!map) {
            map = new Map<number, string>();
            overridesByServer.set(sid, map);
        }
        map.set(Number(sv.variable_id), sv.variable_value);
    }

    for (const s of servers) {
        const sid = Number(s.id);
        const eid = Number(s.egg_id);
        const eggVars = varsByEgg.get(eid) || [];
        const svMap = overridesByServer.get(sid);
        const variables = eggVars.map((ev) => ({
            ...ev,
            server_value: svMap && svMap.has(Number(ev.id)) ? svMap.get(Number(ev.id)) : ev.default_value,
        }));
        result.set(sid, {
            allocations: allocsByServer.get(sid) || [],
            variables,
        });
    }

    return result;
}

function buildBaseUrl(req: Request): string {
    const proto = isHttpsRequest(req) ? 'https' : 'http';
    return `${proto}://${getRequestHost(req)}`;
}

function buildWsBaseUrl(req: Request): string {
    const wsProto = isHttpsRequest(req) ? 'wss' : 'ws';
    return `${wsProto}://${getRequestHost(req)}`;
}

// =========================================================================
// Client Root: List Servers & Permissions
// =========================================================================

router.get('/', async (req: Request, res: Response) => {
    const user = req.user!;
    const type = String(req.query.type || '');
    const page = Math.max(1, Number(req.query.page || 1));
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page || 50)));
    const filterTerm = String((req.query.filter as any)?.['*'] || '').trim().toLowerCase();

    let rows: any[];
    if (user.root_admin && (type === 'admin' || type === 'admin-all')) {
        const sql =
            type === 'admin'
                ? `SELECT s.*,
                          n.name AS node_name,
                          COALESCE(n.fqdn, '127.0.0.1') AS node_fqdn,
                          COALESCE(n.daemonSFTP, 2022) AS daemonSFTP,
                          COALESCE(n.maintenance_mode, 0) AS maintenance_mode,
                          n.node_type,
                          e.features AS egg_features
                   FROM servers s
                   LEFT JOIN nodes n ON n.id = s.node_id
                   LEFT JOIN eggs e ON e.id = s.egg_id
                   WHERE s.owner_id != ? ORDER BY s.id ASC`
                : `SELECT s.*,
                          n.name AS node_name,
                          COALESCE(n.fqdn, '127.0.0.1') AS node_fqdn,
                          COALESCE(n.daemonSFTP, 2022) AS daemonSFTP,
                          COALESCE(n.maintenance_mode, 0) AS maintenance_mode,
                          n.node_type,
                          e.features AS egg_features
                   FROM servers s
                   LEFT JOIN nodes n ON n.id = s.node_id
                   LEFT JOIN eggs e ON e.id = s.egg_id
                   ORDER BY s.id ASC`;
        rows = await db.query<any>(sql, type === 'admin' ? [user.id] : []);
    } else {
        rows = await db.query<any>(
            `SELECT DISTINCT s.*,
                    n.name AS node_name,
                    COALESCE(n.fqdn, '127.0.0.1') AS node_fqdn,
                    COALESCE(n.daemonSFTP, 2022) AS daemonSFTP,
                    COALESCE(n.maintenance_mode, 0) AS maintenance_mode,
                    n.node_type,
                    e.features AS egg_features
             FROM servers s
             LEFT JOIN nodes n ON n.id = s.node_id
             LEFT JOIN eggs e ON e.id = s.egg_id
             LEFT JOIN subusers sub ON sub.server_id = s.id AND sub.user_id = ?
             WHERE s.owner_id = ? OR sub.user_id = ?
             ORDER BY s.id ASC`,
            [user.id, user.id, user.id]
        );
    }

    if (filterTerm) {
        rows = rows.filter(
            (r) =>
                String(r.name || '').toLowerCase().includes(filterTerm) ||
                String(r.uuid || '').toLowerCase().includes(filterTerm) ||
                String(r.uuidShort || '').toLowerCase().includes(filterTerm)
        );
    }

    const total = rows.length;
    const paged = rows.slice((page - 1) * perPage, page * perPage);
    const [relationsMap, allNodes, routing] = await Promise.all([
        loadBatchServerRelations(paged),
        db.query<any>('SELECT id, last_heartbeat_at FROM nodes'),
        getRoutingSettings(false, getRequestHost(req)),
    ]);
    const transformed = paged.map((s) => {
        if (!s.node_name) s.node_name = `Node #${s.node_id}`;
        const rel = relationsMap.get(Number(s.id)) || { allocations: [], variables: [] };
        return transformServer(s, user.id, rel.allocations, rel.variables, true, routing.baseDomain);
    });

    const onlineNodeCount = allNodes.filter((n) => {
        if (Number(n.id) === 1) return true;
        if (hasActiveAgentTunnel(Number(n.id))) return true;
        const hb = parseSqlTimestampMs(n.last_heartbeat_at);
        return hb > 0 && Date.now() - hb < 45_000;
    }).length;

    const payload = paginateList(transformed, total, page, perPage);
    res.json({
        ...payload,
        meta: {
            ...payload.meta,
            play_base_domain: routing.baseDomain || null,
            router_enabled: routing.routerEnabled,
            router_port: routing.routerPort,
            target_host: routing.targetHost || null,
            cluster_nodes: {
                total: allNodes.length || 1,
                online: Math.max(1, onlineNodeCount),
            },
        },
    });
});

router.get('/permissions', (_req: Request, res: Response) => {
    res.json({
        object: 'system_permissions',
        attributes: {
            permissions: SYSTEM_PERMISSIONS,
        },
    });
});

// =========================================================================
// Account Management
// =========================================================================

router.get('/account', (req: Request, res: Response) => {
    res.json(transformAccount(req.user!));
});

router.get('/account/two-factor', async (req: Request, res: Response) => {
    const user = req.user!;
    const secret = generateTotpSecret();
    await db.execute('UPDATE users SET totp_secret = ? WHERE id = ?', [secret, user.id]);
    const appNameSetting = await db.queryOne<{ value: string }>(
        "SELECT value FROM settings WHERE `key` = 'settings:app:name'"
    );
    const issuer = appNameSetting?.value || config.appName;
    const imageUrl = buildTotpUri(issuer, user.email, secret);
    res.json({
        data: {
            image_url_data: imageUrl,
            secret,
        },
    });
});

router.post('/account/two-factor', async (req: Request, res: Response) => {
    const user = await db.queryOne<any>('SELECT * FROM users WHERE id = ?', [req.user!.id]);
    const code = String(req.body?.code || '').trim();
    const password = String(req.body?.password || '');

    if (!user?.totp_secret) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Two-factor setup has not been initialized.'));
        return;
    }

    if (password) {
        const norm = user.password.startsWith('$2y$') ? '$2a$' + user.password.slice(4) : user.password;
        if (!(await bcrypt.compare(password, norm))) {
            res.status(400).json(formatApiError(400, 'InvalidPasswordProvidedException', 'The password provided was invalid.'));
            return;
        }
    }

    if (!verifyTotpCode(user.totp_secret, code, 1)) {
        res.status(400).json(formatApiError(400, 'TwoFactorAuthenticationTokenInvalid', 'The token provided is invalid.'));
        return;
    }

    const recoveryTokens = generateRecoveryTokens(8);
    await db.execute('DELETE FROM user_recovery_tokens WHERE user_id = ?', [user.id]);
    for (const t of recoveryTokens) {
        await db.execute('INSERT INTO user_recovery_tokens (user_id, token) VALUES (?, ?)', [user.id, sha256Hex(t)]);
    }
    await db.execute('UPDATE users SET use_totp = 1, totp_authenticated_at = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);
    await logActivity({ event: 'user:two-factor.enable', ip: req.ip, actorId: user.id, subjectType: 'user', subjectId: user.id });

    res.json({
        object: 'recovery_tokens',
        attributes: {
            tokens: recoveryTokens,
        },
    });
});

router.post('/account/two-factor/disable', async (req: Request, res: Response) => {
    const user = await db.queryOne<any>('SELECT * FROM users WHERE id = ?', [req.user!.id]);
    const password = String(req.body?.password || '');
    const norm = user.password.startsWith('$2y$') ? '$2a$' + user.password.slice(4) : user.password;
    if (!(await bcrypt.compare(password, norm))) {
        res.status(400).json(formatApiError(400, 'InvalidPasswordProvidedException', 'The password provided was invalid.'));
        return;
    }

    await db.execute('UPDATE users SET use_totp = 0, totp_secret = NULL WHERE id = ?', [user.id]);
    await db.execute('DELETE FROM user_recovery_tokens WHERE user_id = ?', [user.id]);
    await logActivity({ event: 'user:two-factor.disable', ip: req.ip, actorId: user.id, subjectType: 'user', subjectId: user.id });
    res.status(204).end();
});

router.put('/account/email', async (req: Request, res: Response) => {
    const user = await db.queryOne<any>('SELECT * FROM users WHERE id = ?', [req.user!.id]);
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');

    const norm = user.password.startsWith('$2y$') ? '$2a$' + user.password.slice(4) : user.password;
    if (!(await bcrypt.compare(password, norm))) {
        res.status(400).json(formatApiError(400, 'InvalidPasswordProvidedException', 'The password provided was invalid.'));
        return;
    }
    if (!email || !email.includes('@')) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'A valid email address is required.'));
        return;
    }

    const dup = await db.queryOne<{ id: number }>('SELECT id FROM users WHERE email = ? AND id != ?', [email, user.id]);
    if (dup) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'This email address is already in use.'));
        return;
    }

    await db.execute('UPDATE users SET email = ? WHERE id = ?', [email, user.id]);
    await logActivity({
        event: 'user:account.email-changed',
        ip: req.ip,
        actorId: user.id,
        properties: { old: user.email, new: email },
    });
    res.status(204).end();
});

router.put('/account/password', async (req: Request, res: Response) => {
    const user = await db.queryOne<any>('SELECT * FROM users WHERE id = ?', [req.user!.id]);
    const currentPassword = String(req.body?.current_password || '');
    const password = String(req.body?.password || '');
    const confirm = String(req.body?.password_confirmation || '');

    const norm = user.password.startsWith('$2y$') ? '$2a$' + user.password.slice(4) : user.password;
    if (!(await bcrypt.compare(currentPassword, norm))) {
        res.status(400).json(formatApiError(400, 'InvalidPasswordProvidedException', 'The current password is incorrect.'));
        return;
    }
    if (password.length < 8 || password !== confirm) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'New password must be at least 8 characters and match confirmation.'));
        return;
    }

    const hash = await bcrypt.hash(password, 10);
    await db.execute('UPDATE users SET password = ? WHERE id = ?', [hash, user.id]);
    // Revoke all other active sessions on password change
    if (req.sessionId) {
        await db.execute('DELETE FROM sessions WHERE user_id = ? AND id != ?', [user.id, req.sessionId]).catch(() => {});
    } else {
        await db.execute('DELETE FROM sessions WHERE user_id = ?', [user.id]).catch(() => {});
    }
    await db.execute('DELETE FROM sessions WHERE user_id = ? AND id != ?', [user.id, req.sessionId || '']);
    await logActivity({ event: 'user:account.password-changed', ip: req.ip, actorId: user.id });
    res.status(204).end();
});

router.get('/account/activity', async (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page || 25)));
    const offset = (page - 1) * perPage;

    const totalRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM activity_logs WHERE actor_id = ?', [
        req.user!.id,
    ]);
    const rows = await db.query<any>(
        'SELECT * FROM activity_logs WHERE actor_id = ? ORDER BY id DESC LIMIT ? OFFSET ?',
        [req.user!.id, perPage, offset]
    );
    const items = rows.map((r) => transformActivityLog(r, req.user!, true));
    res.json(paginateList(items, totalRow?.cnt || 0, page, perPage));
});

router.get('/account/api-keys', async (req: Request, res: Response) => {
    const keys = await db.query<any>('SELECT * FROM api_keys WHERE user_id = ? AND key_type = 1 ORDER BY id DESC', [
        req.user!.id,
    ]);
    res.json({
        object: 'list',
        data: keys.map(transformApiKey),
    });
});

router.post('/account/api-keys', async (req: Request, res: Response) => {
    const description = String(req.body?.description || '').trim();
    const allowedIps = Array.isArray(req.body?.allowed_ips) ? req.body.allowed_ips : [];
    if (!description) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'A description is required.'));
        return;
    }

    const identifier = crypto.randomBytes(8).toString('hex');
    const secret = crypto.randomBytes(24).toString('hex');
    await db.execute(
        'INSERT INTO api_keys (user_id, key_type, identifier, token, allowed_ips, memo) VALUES (?, 1, ?, ?, ?, ?)',
        [req.user!.id, identifier, sha256Hex(secret), JSON.stringify(allowedIps), description]
    );
    const created = await db.queryOne<any>('SELECT * FROM api_keys WHERE identifier = ?', [identifier]);
    await logActivity({ event: 'user:api-key.create', ip: req.ip, actorId: req.user!.id, properties: { identifier } });

    res.json({
        ...transformApiKey(created),
        meta: {
            secret_token: `ptlc_${identifier}${secret}`,
        },
    });
});

router.delete('/account/api-keys/:identifier', async (req: Request, res: Response) => {
    await db.execute('DELETE FROM api_keys WHERE user_id = ? AND identifier = ?', [req.user!.id, req.params.identifier]);
    await logActivity({
        event: 'user:api-key.delete',
        ip: req.ip,
        actorId: req.user!.id,
        properties: { identifier: req.params.identifier },
    });
    res.status(204).end();
});

router.get('/account/ssh-keys', async (req: Request, res: Response) => {
    const rows = await db.query<any>('SELECT * FROM user_ssh_keys WHERE user_id = ? ORDER BY id DESC', [req.user!.id]);
    res.json({ object: 'list', data: rows.map(transformSshKey) });
});

router.post('/account/ssh-keys', async (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const publicKey = String(req.body?.public_key || '').trim();
    if (!name || !publicKey) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Key name and public key are required.'));
        return;
    }
    const fingerprint = `SHA256:${crypto.createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;
    const result = await db.execute(
        'INSERT INTO user_ssh_keys (user_id, name, fingerprint, public_key) VALUES (?, ?, ?, ?)',
        [req.user!.id, name, fingerprint, publicKey]
    );
    const created = await db.queryOne<any>('SELECT * FROM user_ssh_keys WHERE id = ?', [result.insertId]);
    res.json(transformSshKey(created));
});

router.post('/account/ssh-keys/remove', async (req: Request, res: Response) => {
    const fingerprint = String(req.body?.fingerprint || '');
    await db.execute('DELETE FROM user_ssh_keys WHERE user_id = ? AND fingerprint = ?', [req.user!.id, fingerprint]);
    res.status(204).end();
});

// =========================================================================
// Single Server Operations (/api/client/servers/:server)
// =========================================================================

router.get('/servers/:server', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const [{ allocations, variables }, routing] = await Promise.all([
        loadServerRelations(server.id, server.egg_id),
        getRoutingSettings(false, getRequestHost(req)),
    ]);
    const canStartup = req.serverPermissions!.includes('*') || req.serverPermissions!.includes('startup.read');
    const transformed = transformServer(server, req.user!.id, allocations, variables, canStartup, routing.baseDomain);

    res.json({
        ...transformed,
        meta: {
            is_server_owner: Number(server.owner_id) === Number(req.user!.id),
            user_permissions: req.serverPermissions!,
            play_base_domain: routing.baseDomain || null,
            router_enabled: routing.routerEnabled,
            router_port: routing.routerPort,
            target_host: routing.targetHost || null,
        },
    });
});

router.get('/servers/:server/websocket', requireServerAccess('websocket.connect'), async (req: Request, res: Response) => {
    const server = req.server!;
    if (server.status === 'suspended') {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Server is suspended.'));
        return;
    }

    const token = jwt.sign(
        {
            user_id: req.user!.id,
            server_uuid: server.uuid,
            permissions: req.serverPermissions!,
        },
        config.jwtSecret,
        { expiresIn: '15m' }
    );

    res.json({
        data: {
            token,
            socket: `${buildWsBaseUrl(req)}/ws/servers/${server.uuid}`,
        },
    });
});

router.get('/servers/:server/resources', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            const stats = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${server.uuid}/resources`, undefined, {
                timeoutMs: 4500,
            });
            const liveBore =
                typeof stats.bore_endpoint === 'string' && stats.bore_endpoint.trim()
                    ? stats.bore_endpoint.trim().toLowerCase()
                    : getRemoteBoreEndpoint(server.uuid);
            if ('bore_endpoint' in stats) {
                setRemoteBoreEndpoint(server.uuid, stats.bore_endpoint || null);
            }
            res.json({
                object: 'stats',
                attributes: {
                    current_state: stats.state || 'offline',
                    is_suspended: server.status === 'suspended',
                    minekub_endpoint: null,
                    bore_endpoint: liveBore || null,
                    online_mode: typeof stats.online_mode === 'boolean' ? stats.online_mode : null,
                    resources: {
                        memory_bytes: stats.memory_bytes || 0,
                        cpu_absolute: stats.cpu_absolute || 0,
                        disk_bytes: stats.disk_bytes || 0,
                        network_rx_bytes: stats.network?.rx_bytes || 0,
                        network_tx_bytes: stats.network?.tx_bytes || 0,
                        uptime: stats.uptime || 0,
                        tps: stats.tps !== undefined ? Number(stats.tps) : undefined,
                    },
                },
            });
            return;
        } catch {
            // Remote node unreachable — return clean offline stats without touching local serversDir!
            res.json({
                object: 'stats',
                attributes: {
                    current_state: 'offline',
                    is_suspended: server.status === 'suspended',
                    node_offline: true,
                    minekub_endpoint: null,
                    bore_endpoint: null,
                    online_mode: null,
                    resources: {
                        memory_bytes: 0,
                        cpu_absolute: 0,
                        disk_bytes: 0,
                        network_rx_bytes: 0,
                        network_tx_bytes: 0,
                        uptime: 0,
                    },
                },
            });
            return;
        }
    }
    const stats = await processManager.getStats(server.id, server.uuid, server.memory);
    const localHints = getLiveServerNetworkHints(server.uuid, processManager.getServerDir(server.uuid), null);
    res.json({
        object: 'stats',
        attributes: {
            current_state: stats.state,
            is_suspended: server.status === 'suspended',
            minekub_endpoint: null,
            bore_endpoint: localHints.bore_endpoint || null,
            online_mode: localHints.online_mode,
            resources: {
                memory_bytes: stats.memory_bytes,
                cpu_absolute: stats.cpu_absolute,
                disk_bytes: stats.disk_bytes,
                network_rx_bytes: stats.network.rx_bytes,
                network_tx_bytes: stats.network.tx_bytes,
                uptime: stats.uptime,
            },
        },
    });
});

router.get('/servers/:server/activity', requireServerAccess('activity.read'), async (req: Request, res: Response) => {
    const server = req.server!;
    const page = Math.max(1, Number(req.query.page || 1));
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page || 25)));
    const offset = (page - 1) * perPage;

    const totalRow = await db.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM activity_logs WHERE subject_type = 'server' AND subject_id = ?",
        [server.id]
    );
    const rows = await db.query<any>(
        "SELECT * FROM activity_logs WHERE subject_type = 'server' AND subject_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
        [server.id, perPage, offset]
    );

    const actorIds = Array.from(new Set(rows.map((r) => r.actor_id).filter((id): id is number => Boolean(id))));
    const actorMap = new Map<number, any>();
    if (actorIds.length > 0) {
        const placeholders = actorIds.map(() => '?').join(', ');
        const actors = await db.query<any>(`SELECT * FROM users WHERE id IN (${placeholders})`, actorIds);
        for (const a of actors) {
            actorMap.set(Number(a.id), a);
        }
    }

    const items = rows.map((r) => {
        const actor = r.actor_id ? actorMap.get(Number(r.actor_id)) || null : null;
        const viewerCanSeeIp = Boolean(req.user!.root_admin) || r.actor_id === req.user!.id;
        return transformActivityLog(r, actor, viewerCanSeeIp);
    });
    res.json(paginateList(items, totalRow?.cnt || 0, page, perPage));
});

router.post('/servers/:server/command', requireServerAccess('control.console'), async (req: Request, res: Response) => {
    const server = req.server!;
    const command = String(req.body?.command || '').trim();
    if (!command) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'A command must be provided.'));
        return;
    }
    try {
        const node = await getNodeForServer(server.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/command`, { command });
        } else {
            processManager.sendCommand(server.uuid, command);
        }
        await logActivity({
            event: 'server:console.command',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: server.id,
            properties: { command },
        });
        res.status(204).end();
    } catch (err) {
        res.status(502).json(formatApiError(502, 'HttpException', (err as Error).message));
    }
});

router.post('/servers/:server/power', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const signal = String(req.body?.signal || '') as 'start' | 'stop' | 'restart' | 'kill';
    const permMap: Record<string, string> = {
        start: 'control.start',
        stop: 'control.stop',
        kill: 'control.stop',
        restart: 'control.restart',
    };
    const required = permMap[signal];
    if (!required) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Invalid power signal.'));
        return;
    }
    if (!req.serverPermissions!.includes('*') && !req.serverPermissions!.includes(required)) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Insufficient permission for power action.'));
        return;
    }
    try {
        // Security fix (v4.3): enforce suspended & installing guards on BOTH local AND remote nodes
        if (server.status === 'suspended' && (signal === 'start' || signal === 'restart')) {
            res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Server is suspended.'));
            return;
        }
        if (server.status === 'installing') {
            res.status(409).json(formatApiError(409, 'ConflictHttpException', 'Server is currently installing.'));
            return;
        }
        const desiredRunning = signal === 'start' || signal === 'restart';
        const node = await getNodeForServer(server.node_id);
        if (isRemoteNode(node)) {
            const egg = await db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
            const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
            const vars = await db.query<{ env_variable: string; variable_value: string }>(
                `SELECT ev.env_variable, COALESCE(sv.variable_value, ev.default_value) AS variable_value
                 FROM egg_variables ev
                 LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
                 WHERE ev.egg_id = ?`,
                [server.id, server.egg_id]
            );
            const varMap = new Map(vars.map((v) => [v.env_variable, v.variable_value]));
            await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/power`, {
                action: signal,
                serverMeta: {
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
                },
            });
            await markServerDesiredState(server.id, desiredRunning);
        } else {
            await markServerDesiredState(server.id, desiredRunning);
            if (signal === 'kill') {
                await processManager.handlePowerAction(server.id, 'kill');
            } else {
                // Return 204 immediately so slow JAR downloads / graceful stops NEVER time out behind Cloudflare Tunnel!
                void processManager.handlePowerAction(server.id, signal).catch((err) => {
                    logger.error('Async local power action failed', {
                        serverId: server.id,
                        uuid: server.uuid,
                        signal,
                        err: (err as Error).message,
                    });
                });
            }
        }
        await logActivity({
            event: `server:power.${signal}`,
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: server.id,
        });
        res.status(204).end();
    } catch (err) {
        res.status(400).json(formatApiError(400, 'DaemonConnectionException', (err as Error).message));
    }
});

// =========================================================================
// File Manager
// =========================================================================

function handleFileError(res: Response, err: unknown): void {
    if (err instanceof PathTraversalError) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', err.message));
        return;
    }
    res.status(400).json(formatApiError(400, 'FileOperationException', (err as Error).message));
}

router.get('/servers/:server/files/list', requireServerAccess('file.read'), async (req: Request, res: Response) => {
    try {
        const dir = String(req.query.directory || '/');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            const remote = await callRemoteNode<any[]>(node!, 'GET', `/agent/servers/${req.server!.uuid}/files/list?directory=${encodeURIComponent(dir)}`);
            const data = (Array.isArray(remote) ? remote : []).map((e) => ({
                object: 'file_object',
                attributes: {
                    name: e.name,
                    mode: e.isDirectory ? 'drwxr-xr-x' : '-rw-r--r--',
                    mode_bits: e.isDirectory ? '0755' : '0644',
                    size: Number(e.size || 0),
                    is_file: Boolean(e.isFile),
                    is_symlink: false,
                    mimetype: e.isDirectory ? 'inode/directory' : 'text/plain',
                    created_at: e.modifiedAt || new Date().toISOString(),
                    modified_at: e.modifiedAt || new Date().toISOString(),
                },
            }));
            res.json({ object: 'list', data });
            return;
        }
        const entries = await fileManager.listDirectoryAsync(req.server!.uuid, dir);
        res.json({ object: 'list', data: entries.map(transformFileObject) });
    } catch (err) {
        handleFileError(res, err);
    }
});

router.get('/servers/:server/files/contents', requireServerAccess('file.read-content'), async (req: Request, res: Response) => {
    try {
        const file = String(req.query.file || '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            const content = await callRemoteNode<string>(node!, 'GET', `/agent/servers/${req.server!.uuid}/files/contents?file=${encodeURIComponent(file)}`);
            res.type('text/plain').send(typeof content === 'string' ? content : JSON.stringify(content, null, 2));
            return;
        }
        const content = fileManager.getFileContents(req.server!.uuid, file);
        res.type('text/plain').send(content);
    } catch (err) {
        handleFileError(res, err);
    }
});

router.get('/servers/:server/files/download', requireServerAccess('file.read-content'), async (req: Request, res: Response) => {
    try {
        const file = String(req.query.file || '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            const remote = await callRemoteNode<{ filename: string; base64: string }>(
                node!,
                'GET',
                `/agent/servers/${req.server!.uuid}/files/download?file=${encodeURIComponent(file)}`
            );
            if (req.query.direct === '1') {
                const buf = Buffer.from(remote.base64 || '', 'base64');
                res.setHeader('Content-Disposition', `attachment; filename="${path.basename(remote.filename || file).replace(/"/g, '')}"`);
                res.type('application/octet-stream').send(buf);
                return;
            }
            res.json({
                object: 'signed_url',
                attributes: {
                    url: `${buildBaseUrl(req)}/api/client/servers/${req.server!.uuidShort}/files/download?file=${encodeURIComponent(file)}&direct=1`,
                },
            });
            return;
        }
        fileManager.resolveDownloadPath(req.server!.uuid, file);
        const token = jwt.sign(
            {
                server_uuid: req.server!.uuid,
                user_id: req.user!.id,
                file_path: file,
                purpose: 'download',
            },
            config.jwtSecret,
            { expiresIn: '5m' }
        );
        res.json({
            object: 'signed_url',
            attributes: {
                url: `${buildBaseUrl(req)}/api/daemon/servers/${req.server!.uuid}/download?token=${encodeURIComponent(token)}`,
            },
        });
    } catch (err) {
        handleFileError(res, err);
    }
});

// Direct base64/chunk upload endpoint for remote-node & lightweight browser uploads
router.post('/servers/:server/files/upload-chunk-remote', requireServerAccess('file.create'), async (req: Request, res: Response) => {
    try {
        const directory = String(req.body?.directory || '/');
        const filename = path.posix.basename(String(req.body?.filename || ''));
        const base64 = String(req.body?.base64 || '');
        const append = Boolean(req.body?.append);
        if (!filename || filename === '.' || filename === '..') {
            res.status(400).json(formatApiError(400, 'ValidationException', 'Valid filename is required.'));
            return;
        }
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            const out = await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/upload`, {
                directory,
                filename,
                base64,
                append,
            });
            res.json(out);
            return;
        }
        const dest = fileManager.resolveUploadDestination(req.server!.uuid, directory, filename);
        const buf = Buffer.from(base64, 'base64');
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        if (append) {
            await fs.promises.appendFile(dest, buf);
        } else {
            await fs.promises.writeFile(dest, buf);
        }
        processManager.invalidateDiskCache(req.server!.uuid);
        res.json({ ok: true, name: filename, size: buf.length });
    } catch (err) {
        handleFileError(res, err);
    }
});

router.get('/servers/:server/files/upload', requireServerAccess('file.create'), (req: Request, res: Response) => {
    const token = jwt.sign(
        {
            server_uuid: req.server!.uuid,
            user_id: req.user!.id,
            purpose: 'upload',
        },
        config.jwtSecret,
        { expiresIn: '6h' }
    );
    res.json({
        object: 'signed_url',
        attributes: {
            url: `${buildBaseUrl(req)}/api/daemon/servers/${req.server!.uuid}/upload?token=${encodeURIComponent(token)}`,
        },
    });
});

router.post('/servers/:server/files/write', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    try {
        const file = String(req.query.file || '');
        const content = typeof req.body === 'string' ? req.body : String(req.body?.content ?? '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/write?file=${encodeURIComponent(file)}`, content);
            res.status(204).end();
            return;
        }
        fileManager.writeFileContents(req.server!.uuid, file, content);
        processManager.invalidateDiskCache(req.server!.uuid);
        await logActivity({
            event: 'server:file.write',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: req.server!.id,
            properties: { file },
        });
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/create-folder', requireServerAccess('file.create'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const name = String(req.body?.name || '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/create-folder`, { root: rootDir, name });
            res.status(204).end();
            return;
        }
        fileManager.createDirectory(req.server!.uuid, rootDir, name);
        await logActivity({
            event: 'server:file.create-directory',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: req.server!.id,
            properties: { directory: rootDir, name },
        });
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.put('/servers/:server/files/rename', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'PUT', `/agent/servers/${req.server!.uuid}/files/rename`, { root: rootDir, files });
            res.status(204).end();
            return;
        }
        fileManager.renameFiles(req.server!.uuid, rootDir, files);
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/copy', requireServerAccess('file.create'), async (req: Request, res: Response) => {
    try {
        const location = String(req.body?.location || '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/copy`, { location });
            res.status(204).end();
            return;
        }
        fileManager.copyFile(req.server!.uuid, location);
        processManager.invalidateDiskCache(req.server!.uuid);
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/delete', requireServerAccess('file.delete'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/delete`, { root: rootDir, files });
            res.status(204).end();
            return;
        }
        fileManager.deleteFiles(req.server!.uuid, rootDir, files);
        processManager.invalidateDiskCache(req.server!.uuid);
        await logActivity({
            event: 'server:file.delete',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: req.server!.id,
            properties: { directory: rootDir, files },
        });
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/chmod', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/chmod`, { root: rootDir, files });
            res.status(204).end();
            return;
        }
        fileManager.chmodFiles(req.server!.uuid, rootDir, files);
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/compress', requireServerAccess('file.archive'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const files = Array.isArray(req.body?.files) ? req.body.files : [];
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            const remote = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/compress`, {
                root: rootDir,
                files,
            });
            res.json({
                object: 'file_object',
                attributes: {
                    name: remote.name,
                    mode: '-rw-r--r--',
                    mode_bits: '0644',
                    size: Number(remote.size || 0),
                    is_file: true,
                    is_symlink: false,
                    mimetype: 'application/gzip',
                    created_at: remote.createdAt || new Date().toISOString(),
                    modified_at: remote.modifiedAt || new Date().toISOString(),
                },
            });
            return;
        }
        const entry = await fileManager.compressFiles(req.server!.uuid, rootDir, files);
        processManager.invalidateDiskCache(req.server!.uuid);
        res.json(transformFileObject(entry));
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/decompress', requireServerAccess('file.archive'), async (req: Request, res: Response) => {
    try {
        const rootDir = String(req.body?.root || '/');
        const file = String(req.body?.file || '');
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/decompress`, {
                root: rootDir,
                file,
            });
            res.status(204).end();
            return;
        }
        await fileManager.decompressArchive(req.server!.uuid, rootDir, file);
        processManager.invalidateDiskCache(req.server!.uuid);
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

router.post('/servers/:server/files/pull', requireServerAccess('file.create'), async (req: Request, res: Response) => {
    try {
        const url = String(req.body?.url || '');
        const directory = String(req.body?.directory || '/');
        const filename = req.body?.filename ? String(req.body.filename) : undefined;
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/files/pull`, {
                url,
                directory,
                filename,
            });
            res.status(204).end();
            return;
        }
        await fileManager.pullRemoteFile(req.server!.uuid, directory, url, filename);
        processManager.invalidateDiskCache(req.server!.uuid);
        res.status(204).end();
    } catch (err) {
        handleFileError(res, err);
    }
});

// =========================================================================
// Backups
// =========================================================================

router.get('/servers/:server/backups', requireServerAccess('backup.read'), async (req: Request, res: Response) => {
    const server = req.server!;
    const page = Math.max(1, Number(req.query.page || 1));
    const perPage = 20;
    const rows = await db.query<any>('SELECT * FROM backups WHERE server_id = ? ORDER BY id DESC', [server.id]);
    const paged = rows.slice((page - 1) * perPage, page * perPage);
    res.json({
        ...paginateList(paged.map(transformBackup), rows.length, page, perPage),
        meta: {
            ...paginateList(paged.map(transformBackup), rows.length, page, perPage).meta,
            backup_count: rows.length,
        },
    });
});

router.post('/servers/:server/backups', requireServerAccess('backup.create'), async (req: Request, res: Response) => {
    const server = req.server!;
    const existing = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM backups WHERE server_id = ?', [
        server.id,
    ]);
    if (server.backup_limit > 0 && (existing?.cnt || 0) >= server.backup_limit) {
        res.status(400).json(formatApiError(400, 'TooManyBackupsException', 'Server backup limit reached.'));
        return;
    }

    const name = String(req.body?.name || `Backup at ${new Date().toISOString()}`).trim();
    const ignored = String(req.body?.ignored || '');
    const isLocked = Boolean(req.body?.is_locked);
    const node = await getNodeForServer(server.node_id);

    let backup: any;
    if (isRemoteNode(node)) {
        const backupUuid = crypto.randomUUID();
        await db.execute(
            `INSERT INTO backups (server_id, uuid, is_successful, is_locked, name, ignored_files, disk, bytes)
             VALUES (?, ?, 0, ?, ?, ?, 'remote', 0)`,
            [server.id, backupUuid, isLocked ? 1 : 0, name, ignored]
        );
        try {
            const remote = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${server.uuid}/backups`, {
                backupUuid,
                name,
                ignoredFiles: ignored,
            });
            await db.execute(
                'UPDATE backups SET is_successful = 1, checksum = ?, bytes = ?, completed_at = CURRENT_TIMESTAMP WHERE uuid = ?',
                [remote.checksum || null, Number(remote.bytes || 0), backupUuid]
            );
        } catch (err) {
            await db.execute('UPDATE backups SET is_successful = 0, completed_at = CURRENT_TIMESTAMP WHERE uuid = ?', [
                backupUuid,
            ]);
            res.status(502).json(formatApiError(502, 'RemoteBackupException', (err as Error).message));
            return;
        }
        backup = await db.queryOne('SELECT * FROM backups WHERE uuid = ?', [backupUuid]);
    } else {
        backup = await createServerBackup({
            serverId: server.id,
            serverUuid: server.uuid,
            name,
            ignoredFiles: ignored,
            isLocked,
        });
    }
    await logActivity({
        event: 'server:backup.start',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: server.id,
        properties: { name },
    });
    res.json(transformBackup(backup));
});

router.get('/servers/:server/backups/:backup', requireServerAccess('backup.read'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM backups WHERE server_id = ? AND uuid = ?', [
        req.server!.id,
        req.params.backup,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup not found.'));
        return;
    }
    res.json(transformBackup(row));
});

router.get('/servers/:server/backups/:backup/download', requireServerAccess('backup.download'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM backups WHERE server_id = ? AND uuid = ?', [
        req.server!.id,
        req.params.backup,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup not found.'));
        return;
    }
    if (!row.is_successful) {
        res.status(400).json(formatApiError(400, 'BackupNotCompletedException', 'Backup has not completed successfully yet.'));
        return;
    }
    const downloadFilename = sanitizeBackupDownloadFilename(row.name, row.uuid);
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        if (req.query.direct === '1') {
            try {
                const remote = await callRemoteNode<{ base64: string }>(
                    node!,
                    'GET',
                    `/agent/servers/${req.server!.uuid}/backups/${row.uuid}/download`
                );
                const buf = Buffer.from(remote.base64 || '', 'base64');
                res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename.replace(/"/g, '')}"`);
                res.type('application/gzip').send(buf);
            } catch (err) {
                res.status(502).json(formatApiError(502, 'RemoteBackupException', (err as Error).message));
            }
            return;
        }
        res.json({
            object: 'signed_url',
            attributes: {
                url: `${buildBaseUrl(req)}/api/client/servers/${req.server!.uuidShort}/backups/${row.uuid}/download?direct=1`,
            },
        });
        return;
    }
    let archivePath: string;
    try {
        archivePath = resolveBackupArchivePath(req.server!.uuid, row.uuid);
    } catch {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup archive path is invalid.'));
        return;
    }
    if (!fs.existsSync(archivePath) || !fs.statSync(archivePath).isFile()) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup archive file not found on disk.'));
        return;
    }
    const token = jwt.sign(
        {
            server_uuid: req.server!.uuid,
            user_id: req.user!.id,
            backup_uuid: row.uuid,
            filename: downloadFilename,
            purpose: 'backup',
        },
        config.jwtSecret,
        { expiresIn: '15m' }
    );
    res.json({
        object: 'signed_url',
        attributes: {
            url: `${buildBaseUrl(req)}/api/daemon/servers/${req.server!.uuid}/backup?token=${encodeURIComponent(token)}`,
        },
    });
});

router.post('/servers/:server/backups/:backup/lock', requireServerAccess('backup.create'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM backups WHERE server_id = ? AND uuid = ?', [
        req.server!.id,
        req.params.backup,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup not found.'));
        return;
    }
    const nextLock = row.is_locked ? 0 : 1;
    await db.execute('UPDATE backups SET is_locked = ? WHERE id = ?', [nextLock, row.id]);
    const updated = await db.queryOne<any>('SELECT * FROM backups WHERE id = ?', [row.id]);
    res.json(transformBackup(updated));
});

router.post('/servers/:server/backups/:backup/restore', requireServerAccess('backup.restore'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM backups WHERE server_id = ? AND uuid = ?', [
        req.server!.id,
        req.params.backup,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup not found.'));
        return;
    }
    try {
        const node = await getNodeForServer(req.server!.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/backups/${row.uuid}/restore`, {
                truncate: Boolean(req.body?.truncate),
            });
        } else {
            await restoreServerBackup({
                serverId: req.server!.id,
                serverUuid: req.server!.uuid,
                backupUuid: row.uuid,
                truncate: Boolean(req.body?.truncate),
            });
        }
        await logActivity({
            event: 'server:backup.restore-start',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: req.server!.id,
            properties: { name: row.name },
        });
        res.status(204).end();
    } catch (err) {
        res.status(400).json(formatApiError(400, 'BackupRestoreException', (err as Error).message));
    }
});

router.delete('/servers/:server/backups/:backup', requireServerAccess('backup.delete'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM backups WHERE server_id = ? AND uuid = ?', [
        req.server!.id,
        req.params.backup,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Backup not found.'));
        return;
    }
    if (row.is_locked) {
        res.status(400).json(formatApiError(400, 'BackupLockedException', 'Cannot delete a locked backup.'));
        return;
    }
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        await callRemoteNode(node!, 'DELETE', `/agent/servers/${req.server!.uuid}/backups/${row.uuid}`).catch(() => {});
        await db.execute('DELETE FROM backups WHERE uuid = ?', [row.uuid]);
    } else {
        await deleteServerBackup(req.server!.uuid, row.uuid);
    }
    await logActivity({
        event: 'server:backup.delete',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: req.server!.id,
        properties: { name: row.name },
    });
    res.status(204).end();
});

// =========================================================================
// Schedules & Tasks
// =========================================================================

router.get('/servers/:server/schedules', requireServerAccess('schedule.read'), async (req: Request, res: Response) => {
    const rows = await db.query<any>('SELECT * FROM schedules WHERE server_id = ? ORDER BY id ASC', [req.server!.id]);
    const tasksBySchedule = new Map<number, any[]>();
    if (rows.length > 0) {
        const scheduleIds = rows.map((s) => Number(s.id));
        const placeholders = scheduleIds.map(() => '?').join(', ');
        const allTasks = await db.query<any>(
            `SELECT * FROM tasks WHERE schedule_id IN (${placeholders}) ORDER BY sequence_id ASC`,
            scheduleIds
        );
        for (const t of allTasks) {
            const sid = Number(t.schedule_id);
            const list = tasksBySchedule.get(sid) || [];
            list.push(t);
            tasksBySchedule.set(sid, list);
        }
    }
    const items = rows.map((s) => transformSchedule(s, tasksBySchedule.get(Number(s.id)) || []));
    res.json({ object: 'list', data: items });
});

router.post('/servers/:server/schedules', requireServerAccess('schedule.create'), async (req: Request, res: Response) => {
    const { name, minute, hour, day_of_month, month, day_of_week, is_active, only_when_online } = req.body || {};
    const cron = {
        minute: String(minute || '0'),
        hour: String(hour || '*'),
        dayOfMonth: String(day_of_month || '*'),
        month: String(month || '*'),
        dayOfWeek: String(day_of_week || '*'),
    };
    try {
        validateCron(cron);
    } catch (err) {
        res.status(422).json(formatApiError(422, 'ValidationException', (err as Error).message));
        return;
    }

    const nextDate = getNextCronDate(cron).toISOString().slice(0, 19).replace('T', ' ');
    const result = await db.execute(
        `INSERT INTO schedules (server_id, name, cron_day_of_week, cron_month, cron_day_of_month, cron_hour, cron_minute, is_active, only_when_online, next_run_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            req.server!.id,
            String(name || 'Scheduled Task'),
            cron.dayOfWeek,
            cron.month,
            cron.dayOfMonth,
            cron.hour,
            cron.minute,
            is_active === false ? 0 : 1,
            only_when_online ? 1 : 0,
            nextDate,
        ]
    );
    const created = await db.queryOne<any>('SELECT * FROM schedules WHERE id = ?', [result.insertId]);
    res.json(transformSchedule(created, []));
});

router.get('/servers/:server/schedules/:schedule', requireServerAccess('schedule.read'), async (req: Request, res: Response) => {
    const row = await db.queryOne<any>('SELECT * FROM schedules WHERE server_id = ? AND id = ?', [
        req.server!.id,
        req.params.schedule,
    ]);
    if (!row) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Schedule not found.'));
        return;
    }
    const tasks = await db.query<any>('SELECT * FROM tasks WHERE schedule_id = ? ORDER BY sequence_id ASC', [row.id]);
    res.json(transformSchedule(row, tasks));
});

router.post('/servers/:server/schedules/:schedule', requireServerAccess('schedule.update'), async (req: Request, res: Response) => {
    const existing = await db.queryOne<any>('SELECT * FROM schedules WHERE server_id = ? AND id = ?', [
        req.server!.id,
        req.params.schedule,
    ]);
    if (!existing) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Schedule not found.'));
        return;
    }
    const { name, minute, hour, day_of_month, month, day_of_week, is_active, only_when_online } = req.body || {};
    const cron = {
        minute: String(minute ?? existing.cron_minute),
        hour: String(hour ?? existing.cron_hour),
        dayOfMonth: String(day_of_month ?? existing.cron_day_of_month),
        month: String(month ?? existing.cron_month),
        dayOfWeek: String(day_of_week ?? existing.cron_day_of_week),
    };
    try {
        validateCron(cron);
    } catch (err) {
        res.status(422).json(formatApiError(422, 'ValidationException', (err as Error).message));
        return;
    }
    const nextDate = getNextCronDate(cron).toISOString().slice(0, 19).replace('T', ' ');
    await db.execute(
        `UPDATE schedules SET name = ?, cron_day_of_week = ?, cron_month = ?, cron_day_of_month = ?, cron_hour = ?, cron_minute = ?, is_active = ?, only_when_online = ?, next_run_at = ? WHERE id = ?`,
        [
            String(name ?? existing.name),
            cron.dayOfWeek,
            cron.month,
            cron.dayOfMonth,
            cron.hour,
            cron.minute,
            is_active === undefined ? existing.is_active : is_active ? 1 : 0,
            only_when_online === undefined ? existing.only_when_online : only_when_online ? 1 : 0,
            nextDate,
            existing.id,
        ]
    );
    const updated = await db.queryOne<any>('SELECT * FROM schedules WHERE id = ?', [existing.id]);
    const tasks = await db.query<any>('SELECT * FROM tasks WHERE schedule_id = ? ORDER BY sequence_id ASC', [existing.id]);
    res.json(transformSchedule(updated, tasks));
});

router.post('/servers/:server/schedules/:schedule/execute', requireServerAccess('schedule.update'), async (req: Request, res: Response) => {
    const existing = await db.queryOne<any>('SELECT * FROM schedules WHERE server_id = ? AND id = ?', [
        req.server!.id,
        req.params.schedule,
    ]);
    if (!existing) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Schedule not found.'));
        return;
    }
    executeSchedule(existing.id).catch(() => {});
    res.status(202).end();
});

router.delete('/servers/:server/schedules/:schedule', requireServerAccess('schedule.delete'), async (req: Request, res: Response) => {
    await db.execute('DELETE FROM schedules WHERE server_id = ? AND id = ?', [req.server!.id, req.params.schedule]);
    res.status(204).end();
});

router.post('/servers/:server/schedules/:schedule/tasks', requireServerAccess('schedule.update'), async (req: Request, res: Response) => {
    const schedule = await db.queryOne<any>('SELECT * FROM schedules WHERE server_id = ? AND id = ?', [
        req.server!.id,
        req.params.schedule,
    ]);
    if (!schedule) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Schedule not found.'));
        return;
    }
    const maxSeq = await db.queryOne<{ m: number | null }>('SELECT MAX(sequence_id) AS m FROM tasks WHERE schedule_id = ?', [
        schedule.id,
    ]);
    const seq = (maxSeq?.m || 0) + 1;
    const { action, payload, time_offset, continue_on_failure } = req.body || {};
    const resIns = await db.execute(
        'INSERT INTO tasks (schedule_id, sequence_id, action, payload, time_offset, continue_on_failure) VALUES (?, ?, ?, ?, ?, ?)',
        [
            schedule.id,
            seq,
            String(action || 'command'),
            String(payload || ''),
            Math.max(0, Number(time_offset || 0)),
            continue_on_failure ? 1 : 0,
        ]
    );
    const created = await db.queryOne<any>('SELECT * FROM tasks WHERE id = ?', [resIns.insertId]);
    res.json(transformTask(created));
});

router.post('/servers/:server/schedules/:schedule/tasks/:task', requireServerAccess('schedule.update'), async (req: Request, res: Response) => {
    const task = await db.queryOne<any>(
        'SELECT t.* FROM tasks t JOIN schedules s ON s.id = t.schedule_id WHERE s.server_id = ? AND s.id = ? AND t.id = ?',
        [req.server!.id, req.params.schedule, req.params.task]
    );
    if (!task) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Task not found.'));
        return;
    }
    const { action, payload, time_offset, continue_on_failure } = req.body || {};
    await db.execute(
        'UPDATE tasks SET action = ?, payload = ?, time_offset = ?, continue_on_failure = ? WHERE id = ?',
        [
            String(action ?? task.action),
            String(payload ?? task.payload),
            time_offset === undefined ? task.time_offset : Math.max(0, Number(time_offset)),
            continue_on_failure === undefined ? task.continue_on_failure : continue_on_failure ? 1 : 0,
            task.id,
        ]
    );
    const updated = await db.queryOne<any>('SELECT * FROM tasks WHERE id = ?', [task.id]);
    res.json(transformTask(updated));
});

router.delete('/servers/:server/schedules/:schedule/tasks/:task', requireServerAccess('schedule.update'), async (req: Request, res: Response) => {
    await db.execute(
        'DELETE FROM tasks WHERE id = ? AND schedule_id IN (SELECT id FROM schedules WHERE server_id = ? AND id = ?)',
        [req.params.task, req.server!.id, req.params.schedule]
    );
    res.status(204).end();
});

// =========================================================================
// Network Allocations
// =========================================================================

router.get('/servers/:server/network/allocations', requireServerAccess('allocation.read'), async (req: Request, res: Response) => {
    const allocs = await db.query<any>('SELECT * FROM allocations WHERE server_id = ? ORDER BY id ASC', [req.server!.id]);
    res.json({
        object: 'list',
        data: allocs.map((a) => transformAllocation(a, req.server!.allocation_id)),
    });
});

router.post('/servers/:server/network/allocations', requireServerAccess('allocation.create'), async (req: Request, res: Response) => {
    const server = req.server!;
    const current = await db.query<any>('SELECT * FROM allocations WHERE server_id = ?', [server.id]);
    if (server.allocation_limit > 0 && current.length >= server.allocation_limit) {
        res.status(400).json(formatApiError(400, 'AllocationLimitException', 'Allocation limit reached.'));
        return;
    }
    const free = await db.queryOne<any>(
        'SELECT * FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port ASC LIMIT 1',
        [server.node_id]
    );
    if (!free) {
        res.status(400).json(formatApiError(400, 'NoAvailableAllocationsException', 'No free port allocations available on local node.'));
        return;
    }
    await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [server.id, free.id]);
    const updated = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ?', [free.id]);
    res.json(transformAllocation(updated, server.allocation_id));
});

router.post('/servers/:server/network/allocations/:allocation', requireServerAccess('allocation.update'), async (req: Request, res: Response) => {
    const alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ? AND server_id = ?', [
        req.params.allocation,
        req.server!.id,
    ]);
    if (!alloc) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Allocation not found.'));
        return;
    }
    await db.execute('UPDATE allocations SET notes = ? WHERE id = ?', [String(req.body?.notes || ''), alloc.id]);
    const updated = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ?', [alloc.id]);
    res.json(transformAllocation(updated, req.server!.allocation_id));
});

router.post('/servers/:server/network/allocations/:allocation/primary', requireServerAccess('allocation.update'), async (req: Request, res: Response) => {
    const alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ? AND server_id = ?', [
        req.params.allocation,
        req.server!.id,
    ]);
    if (!alloc) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Allocation not found.'));
        return;
    }
    await db.execute('UPDATE servers SET allocation_id = ? WHERE id = ?', [alloc.id, req.server!.id]);
    res.json(transformAllocation(alloc, alloc.id));
});

router.delete('/servers/:server/network/allocations/:allocation', requireServerAccess('allocation.delete'), async (req: Request, res: Response) => {
    if (Number(req.params.allocation) === Number(req.server!.allocation_id)) {
        res.status(400).json(formatApiError(400, 'CannotDeletePrimaryAllocation', 'Cannot delete the primary allocation.'));
        return;
    }
    await db.execute('UPDATE allocations SET server_id = NULL, notes = NULL WHERE id = ? AND server_id = ?', [
        req.params.allocation,
        req.server!.id,
    ]);
    res.status(204).end();
});

// =========================================================================
// Subusers
// =========================================================================

router.get('/servers/:server/users', requireServerAccess('user.read'), async (req: Request, res: Response) => {
    const subs = await db.query<any>('SELECT * FROM subusers WHERE server_id = ?', [req.server!.id]);
    const userMap = new Map<number, any>();
    if (subs.length > 0) {
        const userIds = Array.from(new Set(subs.map((s) => Number(s.user_id))));
        const placeholders = userIds.map(() => '?').join(', ');
        const users = await db.query<any>(`SELECT * FROM users WHERE id IN (${placeholders})`, userIds);
        for (const u of users) {
            userMap.set(Number(u.id), u);
        }
    }
    const items = subs.map((sub) => transformSubuser(sub, userMap.get(Number(sub.user_id)) || null));
    res.json({ object: 'list', data: items });
});

router.post('/servers/:server/users', requireServerAccess('user.create'), async (req: Request, res: Response) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    let permissions: string[];
    try {
        permissions = sanitizeSubuserPermissions(req.body?.permissions, req.serverPermissions || []);
    } catch (err) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', (err as Error).message));
        return;
    }
    const targetUser = await db.queryOne<any>('SELECT * FROM users WHERE LOWER(email) = ?', [email]);
    if (!targetUser) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'No user with that email address was found.'));
        return;
    }
    if (targetUser.id === req.server!.owner_id) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Cannot add the server owner as a subuser.'));
        return;
    }
    const existing = await db.queryOne<any>('SELECT * FROM subusers WHERE server_id = ? AND user_id = ?', [
        req.server!.id,
        targetUser.id,
    ]);
    if (existing) {
        res.status(400).json(formatApiError(400, 'ServerSubuserExistsException', 'User is already a subuser on this server.'));
        return;
    }
    const resIns = await db.execute('INSERT INTO subusers (user_id, server_id, permissions) VALUES (?, ?, ?)', [
        targetUser.id,
        req.server!.id,
        JSON.stringify(permissions),
    ]);
    const created = await db.queryOne<any>('SELECT * FROM subusers WHERE id = ?', [resIns.insertId]);
    res.json(transformSubuser(created, targetUser));
});

router.post('/servers/:server/users/:user', requireServerAccess('user.update'), async (req: Request, res: Response) => {
    const targetUser = await db.queryOne<any>('SELECT * FROM users WHERE uuid = ?', [req.params.user]);
    if (!targetUser) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'User not found.'));
        return;
    }
    const existingSub = await db.queryOne<any>('SELECT id FROM subusers WHERE server_id = ? AND user_id = ?', [
        req.server!.id,
        targetUser.id,
    ]);
    if (!existingSub) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Subuser record not found on this server.'));
        return;
    }
    let permissions: string[];
    try {
        permissions = sanitizeSubuserPermissions(req.body?.permissions, req.serverPermissions || []);
    } catch (err) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', (err as Error).message));
        return;
    }
    await db.execute('UPDATE subusers SET permissions = ? WHERE server_id = ? AND user_id = ?', [
        JSON.stringify(permissions),
        req.server!.id,
        targetUser.id,
    ]);
    const updated = await db.queryOne<any>('SELECT * FROM subusers WHERE server_id = ? AND user_id = ?', [
        req.server!.id,
        targetUser.id,
    ]);
    res.json(transformSubuser(updated, targetUser));
});

router.delete('/servers/:server/users/:user', requireServerAccess('user.delete'), async (req: Request, res: Response) => {
    const targetUser = await db.queryOne<any>('SELECT * FROM users WHERE uuid = ?', [req.params.user]);
    if (targetUser) {
        await db.execute('DELETE FROM subusers WHERE server_id = ? AND user_id = ?', [req.server!.id, targetUser.id]);
    }
    res.status(204).end();
});

// =========================================================================
// Databases
// =========================================================================

router.get('/servers/:server/databases', requireServerAccess('database.read'), async (req: Request, res: Response) => {
    const rows = await db.query<any>(
        `SELECT d.*, dh.host AS host_address, dh.port AS host_port
         FROM databases d JOIN database_hosts dh ON dh.id = d.database_host_id
         WHERE d.server_id = ?`,
        [req.server!.id]
    );
    const includePwd =
        req.serverPermissions!.includes('*') || req.serverPermissions!.includes('database.view_password');
    res.json({ object: 'list', data: rows.map((r) => transformDatabase(r, includePwd)) });
});

router.post('/servers/:server/databases', requireServerAccess('database.create'), async (req: Request, res: Response) => {
    const server = req.server!;
    const countRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM databases WHERE server_id = ?', [
        server.id,
    ]);
    if (server.database_limit > 0 && (countRow?.cnt || 0) >= server.database_limit) {
        res.status(400).json(formatApiError(400, 'DatabaseLimitException', 'Database limit reached.'));
        return;
    }
    const host = await db.queryOne<any>('SELECT * FROM database_hosts ORDER BY id ASC LIMIT 1');
    if (!host) {
        res.status(400).json(formatApiError(400, 'NoDatabaseHostException', 'No database host is configured in Admin -> Databases.'));
        return;
    }
    const dbName = `s${server.id}_${String(req.body?.database || 'db').replace(/[^a-zA-Z0-9_]/g, '')}`;
    const username = `u${server.id}_${crypto.randomBytes(4).toString('hex')}`;
    const password = crypto.randomBytes(12).toString('base64url');
    const remote = String(req.body?.remote || '%');

    const resIns = await db.execute(
        'INSERT INTO databases (server_id, database_host_id, `database`, username, remote, password) VALUES (?, ?, ?, ?, ?, ?)',
        [server.id, host.id, dbName, username, remote, password]
    );
    const created = await db.queryOne<any>(
        'SELECT d.*, dh.host AS host_address, dh.port AS host_port FROM databases d JOIN database_hosts dh ON dh.id = d.database_host_id WHERE d.id = ?',
        [resIns.insertId]
    );
    res.json(transformDatabase(created, true));
});

router.post('/servers/:server/databases/:database/rotate-password', requireServerAccess('database.update'), async (req: Request, res: Response) => {
    const newPwd = crypto.randomBytes(12).toString('base64url');
    const upd = await db.execute('UPDATE databases SET password = ? WHERE id = ? AND server_id = ?', [
        newPwd,
        req.params.database,
        req.server!.id,
    ]);
    if (upd.affectedRows === 0) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Database not found on this server.'));
        return;
    }
    const updated = await db.queryOne<any>(
        'SELECT d.*, dh.host AS host_address, dh.port AS host_port FROM databases d JOIN database_hosts dh ON dh.id = d.database_host_id WHERE d.id = ? AND d.server_id = ?',
        [req.params.database, req.server!.id]
    );
    if (!updated) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Database not found on this server.'));
        return;
    }
    res.json(transformDatabase(updated, true));
});

router.delete('/servers/:server/databases/:database', requireServerAccess('database.delete'), async (req: Request, res: Response) => {
    await db.execute('DELETE FROM databases WHERE id = ? AND server_id = ?', [req.params.database, req.server!.id]);
    res.status(204).end();
});

// =========================================================================
// Startup & Settings
// =========================================================================

router.get('/servers/:server/startup', requireServerAccess('startup.read'), async (req: Request, res: Response) => {
    const server = req.server!;
    const { allocations, variables } = await loadServerRelations(server.id, server.egg_id);
    const transformed = transformServer(server, req.user!.id, allocations, variables, true);
    let dockerImages: Record<string, string> = {};
    try {
        dockerImages = JSON.parse(server.docker_images || '{}');
    } catch {
        dockerImages = {};
    }

    res.json({
        object: 'list',
        data: variables.filter((v) => Boolean(v.user_viewable)).map(transformEggVariable),
        meta: {
            startup_command: transformed.attributes.invocation,
            raw_startup_command: server.startup,
            docker_images: dockerImages,
            auto_start: server.auto_start === undefined || server.auto_start === null ? true : Boolean(Number(server.auto_start)),
            was_running: Boolean(Number(server.was_running || 0)),
            restart_policy: server.restart_policy || 'on-failure',
        },
    });
});

router.put('/servers/:server/startup/variable', requireServerAccess('startup.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const key = String(req.body?.key || '');
    const value = String(req.body?.value ?? '');

    const eggVar = await db.queryOne<any>('SELECT * FROM egg_variables WHERE egg_id = ? AND env_variable = ?', [
        server.egg_id,
        key,
    ]);
    if (!eggVar || !eggVar.user_editable) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Variable does not exist or is not editable.'));
        return;
    }

    const validationError = validateEggVariableValue(value, eggVar.rules || '');
    if (validationError) {
        res.status(422).json(formatApiError(422, 'ValidationException', validationError));
        return;
    }

    const existing = await db.queryOne<any>(
        'SELECT id FROM server_variables WHERE server_id = ? AND variable_id = ?',
        [server.id, eggVar.id]
    );
    if (existing) {
        await db.execute('UPDATE server_variables SET variable_value = ? WHERE id = ?', [value, existing.id]);
    } else {
        await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
            server.id,
            eggVar.id,
            value,
        ]);
    }

    const { allocations, variables } = await loadServerRelations(server.id, server.egg_id);
    const transformed = transformServer(server, req.user!.id, allocations, variables, true);

    res.json({
        ...transformEggVariable({ ...eggVar, server_value: value }),
        meta: {
            startup_command: transformed.attributes.invocation,
            raw_startup_command: server.startup,
            auto_start: server.auto_start === undefined || server.auto_start === null ? true : Boolean(Number(server.auto_start)),
            was_running: Boolean(Number(server.was_running || 0)),
            restart_policy: server.restart_policy || 'on-failure',
        },
    });
});

router.put('/servers/:server/settings/auto-start', requireServerAccess('startup.update'), async (req: Request, res: Response) => {
    const autoStart = Boolean(req.body?.auto_start ?? req.body?.autoStart ?? true);
    const rawPolicy = req.body?.restart_policy ?? req.body?.restartPolicy;
    const allowedPolicies = new Set(['on-failure', 'always', 'never']);
    let restartPolicy: 'on-failure' | 'always' | 'never' | undefined;
    if (rawPolicy !== undefined) {
        const normalized = String(rawPolicy).trim().toLowerCase();
        if (!allowedPolicies.has(normalized)) {
            res.status(422).json(formatApiError(422, 'ValidationException', 'restart_policy must be on-failure, always, or never.'));
            return;
        }
        restartPolicy = normalized as 'on-failure' | 'always' | 'never';
    }
    await setServerAutoStart(req.server!.id, autoStart, restartPolicy);
    await logActivity({
        event: 'server:settings.auto_start',
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: req.server!.id,
        ip: req.ip,
        properties: { auto_start: autoStart, restart_policy: restartPolicy || req.server!.restart_policy || 'on-failure' },
    });
    res.json({
        ok: true,
        auto_start: autoStart,
        restart_policy: restartPolicy || req.server!.restart_policy || 'on-failure',
    });
});

router.post('/servers/:server/settings/rename', requireServerAccess('settings.rename'), async (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const description = req.body?.description !== undefined ? String(req.body.description) : req.server!.description;
    if (!name) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Server name is required.'));
        return;
    }
    const clash = await db.queryOne<{ id: number; name: string }>(
        'SELECT id, name FROM servers WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1',
        [name, req.server!.id]
    );
    if (clash) {
        res.status(409).json(
            formatApiError(
                409,
                'ServerNameConflictException',
                `A server named "${clash.name}" already exists. Please choose a different name.`
            )
        );
        return;
    }
    const oldName = String(req.server!.name || '');
    const oldSub = String(req.server!.subdomain || '').trim().toLowerCase();
    const shouldAutoSyncSub = !oldSub || oldSub === slugifySubdomain(oldName);
    let nextSub = oldSub;
    if (shouldAutoSyncSub) {
        const candidateCheck = await checkServerIdentityAvailable({
            name,
            subdomain: slugifySubdomain(name),
            excludeServerId: req.server!.id,
            reqHost: getRequestHost(req),
        });
        if (candidateCheck.ok && candidateCheck.label && candidateCheck.label !== oldSub) {
            nextSub = candidateCheck.label;
        }
    }
    if (nextSub && nextSub !== oldSub) {
        await db.execute('UPDATE servers SET name = ?, description = ?, subdomain = ? WHERE id = ?', [
            name,
            description,
            nextSub,
            req.server!.id,
        ]);
        invalidateMcRouterCache();
        const alloc = await db.queryOne<{ port: number }>('SELECT port FROM allocations WHERE id = ?', [req.server!.allocation_id]);
        void syncCloudflareSrvRecord({
            serverId: req.server!.id,
            label: nextSub,
            port: Number(alloc?.port || 25565),
            prevRecordId: req.server!.cf_dns_record_id || null,
        }).catch(() => {});
    } else {
        await db.execute('UPDATE servers SET name = ?, description = ? WHERE id = ?', [name, description, req.server!.id]);
    }
    await logActivity({
        event: 'server:settings.rename',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: req.server!.id,
        properties: { name },
    });
    res.status(204).end();
});

router.post('/servers/:server/settings/reinstall', requireServerAccess('settings.reinstall'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        const egg = await db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
        const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
        const verVar = await db.queryOne<{ val: string }>(
            `SELECT sv.variable_value AS val FROM server_variables sv
             JOIN egg_variables ev ON ev.id = sv.variable_id
             WHERE sv.server_id = ? AND ev.env_variable = 'MINECRAFT_VERSION'`,
            [server.id]
        );
        callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/software`, {
            software: egg?.software_type || 'paper',
            mcVersion: verVar?.val || 'latest',
            jarFile: 'server.jar',
            port: alloc?.port || 25565,
            name: server.name,
            wipeOldJar: true,
        }).catch(() => {});
    } else {
        processManager.installServer(server.id).catch(() => {});
    }
    await logActivity({
        event: 'server:settings.reinstall',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: server.id,
    });
    res.status(204).end();
});

router.put('/servers/:server/settings/docker-image', requireServerAccess('startup.docker-image'), async (req: Request, res: Response) => {
    const dockerImage = String(req.body?.docker_image || '').trim();
    if (!dockerImage) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Java/Runtime image is required.'));
        return;
    }
    await db.execute('UPDATE servers SET image = ? WHERE id = ?', [dockerImage, req.server!.id]);
    res.status(204).end();
});

// =========================================================================
// Astro Cloud Extensions: Theme/SFX Preferences, Players, Software/Version Changer, Minekube & Modrinth
// =========================================================================

router.get('/preferences', async (req: Request, res: Response) => {
    const u = req.user!;
    const theme = u.theme_preference || 'aurora-borealis';
    res.json({
        theme,
        theme_preference: theme,
        sfxEnabled: u.sfx_enabled === undefined ? true : Boolean(u.sfx_enabled),
        sfxVolume: typeof u.sfx_volume === 'number' ? u.sfx_volume : 0.65,
    });
});

router.put('/preferences', async (req: Request, res: Response) => {
    const u = req.user!;
    const theme = String(req.body?.theme || req.body?.theme_preference || u.theme_preference || 'aurora-borealis').slice(0, 64);
    const sfxEnabled = req.body?.sfxEnabled === undefined ? (u.sfx_enabled === undefined ? 1 : u.sfx_enabled ? 1 : 0) : req.body.sfxEnabled ? 1 : 0;
    const rawVol = req.body?.sfxVolume === undefined ? (typeof u.sfx_volume === 'number' ? u.sfx_volume : 0.65) : Number(req.body.sfxVolume);
    const sfxVolume = Number.isNaN(rawVol) ? 0.65 : Math.min(1, Math.max(0, rawVol));
    await db.execute(
        'UPDATE users SET theme_preference = ?, sfx_enabled = ?, sfx_volume = ? WHERE id = ?',
        [theme, sfxEnabled, sfxVolume, u.id]
    );
    res.json({ ok: true, theme, theme_preference: theme, sfxEnabled: Boolean(sfxEnabled), sfxVolume });
});

router.get('/minecraft/catalog', async (_req: Request, res: Response) => {
    const eggs = await db.query<any>('SELECT id, name, software_type, description FROM eggs ORDER BY id ASC');
    res.json({
        softwares: SOFTWARE_DEFINITIONS,
        software: SOFTWARE_DEFINITIONS,
        eggs,
    });
});

router.get('/minecraft/versions/:software', async (req: Request, res: Response) => {
    const software = String(req.params.software || 'paper').toLowerCase() as SupportedSoftware;
    const versions = await fetchVersionsForSoftware(software);
    res.json({ software, versions });
});

router.get('/servers/:server/players', requireServerAccess('control.console'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            const snap = await callRemoteNode(node!, 'GET', `/agent/servers/${server.uuid}/players`);
            res.json(snap);
            return;
        } catch (err) {
            res.status(502).json(formatApiError(502, 'DaemonConnectionException', (err as Error).message));
            return;
        }
    }
    const serverDir = processManager.getServerDir(server.uuid);
    res.json(playerManager.getSnapshot(server.uuid, serverDir));
});

router.post('/servers/:server/players/action', requireServerAccess('control.console'), async (req: Request, res: Response) => {
    const server = req.server!;
    const action = String(req.body?.action || '').trim();
    const node = await getNodeForServer(server.node_id);

    try {
        if (isRemoteNode(node)) {
            const out = await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/players/action`, req.body || {});
            res.json(out);
            return;
        }

        const built = playerManager.buildPlayerCommand(action, req.body || {});
        processManager.sendCommand(server.uuid, built.command);
        await logActivity({
            event: 'server:player.action',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: server.id,
            properties: { action, command: built.command, summary: built.eventSummary },
        });
        res.json({ ok: true, command: built.command, summary: built.eventSummary });
    } catch (err) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', (err as Error).message));
    }
});

router.get('/servers/:server/software', requireServerAccess('startup.read'), async (req: Request, res: Response) => {
    const server = req.server!;
    const egg = await db.queryOne<any>('SELECT * FROM eggs WHERE id = ?', [server.egg_id]);
    const mcVar = await db.queryOne<any>(
        `SELECT COALESCE(sv.variable_value, ev.default_value) AS val
         FROM egg_variables ev
         LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
         WHERE ev.egg_id = ? AND ev.env_variable = 'MINECRAFT_VERSION'`,
        [server.id, server.egg_id]
    );
    const jarVar = await db.queryOne<any>(
        `SELECT COALESCE(sv.variable_value, ev.default_value) AS val
         FROM egg_variables ev
         LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
         WHERE ev.egg_id = ? AND ev.env_variable = 'SERVER_JARFILE'`,
        [server.id, server.egg_id]
    );
    const eggs = await db.query<any>('SELECT id, name, software_type, description FROM eggs ORDER BY id ASC');
    const currentSoftware = egg?.software_type || 'paper';
    const currentVersion = mcVar?.val || 'latest';
    res.json({
        software: currentSoftware,
        version: currentVersion,
        currentSoftware,
        currentEggName: egg?.name || 'Paper',
        currentVersion,
        jarFile: jarVar?.val || 'server.jar',
        softwares: SOFTWARE_DEFINITIONS,
        eggs,
    });
});

router.post('/servers/:server/software', requireServerAccess('startup.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const software = String(req.body?.software || 'paper').toLowerCase() as SupportedSoftware;
    const mcVersion = String(req.body?.mcVersion || req.body?.version || 'latest').trim();
    let jarFile: string;
    try {
        jarFile = sanitizeJarFilename(req.body?.jarFile, 'server.jar');
    } catch (err) {
        res.status(400).json(formatApiError(400, 'ValidationException', (err as Error).message));
        return;
    }
    const wipeOldJar = req.body?.wipeOldJar !== false;
    const wipeWorld = Boolean(req.body?.wipeWorld ?? req.body?.wipe);

    const targetEgg =
        (await db.queryOne<any>('SELECT * FROM eggs WHERE LOWER(software_type) = ?', [software])) ||
        (await db.queryOne<any>('SELECT * FROM eggs WHERE id = ?', [server.egg_id]));

    const node = await getNodeForServer(server.node_id);

    try {
        if (targetEgg && Number(targetEgg.id) !== Number(server.egg_id)) {
            await db.execute('UPDATE servers SET egg_id = ?, startup = ?, image = ? WHERE id = ?', [
                targetEgg.id,
                targetEgg.startup,
                'java:auto',
                server.id,
            ]);
        }

        const effectiveEggId = targetEgg ? targetEgg.id : server.egg_id;
        const eggVars = await db.query<any>('SELECT * FROM egg_variables WHERE egg_id = ?', [effectiveEggId]);
        for (const ev of eggVars) {
            let val = ev.default_value;
            if (ev.env_variable === 'MINECRAFT_VERSION') val = mcVersion;
            if (ev.env_variable === 'SERVER_JARFILE') val = jarFile;
            const existingSv = await db.queryOne<any>(
                'SELECT id FROM server_variables WHERE server_id = ? AND variable_id = ?',
                [server.id, ev.id]
            );
            if (existingSv) {
                await db.execute('UPDATE server_variables SET variable_value = ? WHERE id = ?', [val, existingSv.id]);
            } else {
                await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
                    server.id,
                    ev.id,
                    val,
                ]);
            }
        }

        const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
        const serverPort = alloc?.port || 25565;

        if (isRemoteNode(node)) {
            const out = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${server.uuid}/software`, {
                software,
                mcVersion,
                jarFile,
                port: serverPort,
                name: server.name,
                wipeOldJar,
                wipeWorld,
            });
            res.json({ ok: true, software, installedMcVersion: out.installedMcVersion });
            return;
        }

        const state = processManager.getState(server.uuid);
        if (state !== 'offline') {
            await processManager.stopServer(server.id, false);
            await new Promise((r) => setTimeout(r, 2500));
        }

        const serverDir = processManager.getServerDir(server.uuid);
        if (wipeOldJar) {
            const oldJar = path.join(serverDir, jarFile);
            if (fs.existsSync(oldJar)) {
                await fs.promises.rm(oldJar, { force: true });
            }
        }
        if (wipeWorld) {
            for (const w of ['world', 'world_nether', 'world_the_end']) {
                await fs.promises.rm(path.join(serverDir, w), { recursive: true, force: true });
            }
        }

        const result = await installMinecraftServer({
            serverDir,
            software,
            mcVersion,
            jarFile,
            serverPort,
            serverName: server.name,
            acceptEula: true,
        });
        processManager.invalidateDiskCache(server.uuid);

        await logActivity({
            event: 'server:software.change',
            ip: req.ip,
            actorId: req.user!.id,
            subjectType: 'server',
            subjectId: server.id,
            properties: { software, mcVersion: result.installedMcVersion },
        });

        res.json({ ok: true, software, installedMcVersion: result.installedMcVersion });
    } catch (err) {
        res.status(500).json(formatApiError(500, 'SoftwareInstallException', (err as Error).message));
    }
});

router.get('/servers/:server/minekube', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const egg = await db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
    const sw = egg?.software_type || 'paper';
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            const status = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${server.uuid}/minekube?software=${encodeURIComponent(sw)}`);
            const resolvedEp = status?.endpoint || server.minekub_endpoint || null;
            if (status?.endpoint && status.endpoint !== server.minekub_endpoint) {
                void db.execute('UPDATE servers SET minekub_enabled = 1, minekub_endpoint = ? WHERE uuid = ?', [
                    String(status.endpoint).slice(0, 190),
                    server.uuid,
                ]).catch(() => {});
            }
            res.json({
                ...status,
                nodeOffline: false,
                nodeName: node!.name,
                endpoint: resolvedEp,
                customDomain: server.custom_domain || status?.customDomain || null,
                cfTunnelHostname: server.cf_tunnel_hostname || status?.cfTunnelHostname || null,
            });
            return;
        } catch (err) {
            const ep = server.minekub_endpoint || null;
            res.json({
                nodeOffline: true,
                nodeName: node!.name,
                offlineError: (err as Error).message,
                installed: Boolean(server.minekub_enabled || ep),
                enabled: Boolean(server.minekub_enabled),
                endpoint: ep,
                customName: ep ? String(ep).replace(/\.play\.minekube\.net$/i, '') : null,
                customDomain: server.custom_domain || null,
                cfTunnelHostname: server.cf_tunnel_hostname || null,
                cfTunnelActive: false,
                boreEndpoint: null,
                boreActive: false,
                diagnostics: {},
            });
            return;
        }
    }
    const serverDir = processManager.getServerDir(server.uuid);
    res.json(
        getMinekubeStatus(
            server.uuid,
            serverDir,
            sw,
            server.minekub_endpoint,
            server.minekub_enabled,
            server.custom_domain,
            server.cf_tunnel_hostname
        )
    );
});

// =========================================================================
// SUBDOMAINS, CUSTOM DOMAINS, LIVE DNS VERIFIER & NETWORK ENDPOINTS
// =========================================================================

function detectLocalLegacyConnectJars(serverDir: string): string[] {
    const found: string[] = [];
    for (const folder of ['plugins', 'mods']) {
        const p = path.join(serverDir, folder);
        try {
            if (!fs.existsSync(p)) continue;
            for (const f of fs.readdirSync(p)) {
                if (/^connect[\w.-]*\.jar$/i.test(f) || /^minekube[\w.-]*\.jar$/i.test(f)) {
                    found.push(`${folder}/${f}`);
                }
            }
        } catch {}
    }
    return found;
}

function updateServerPropertiesOnlineModeOnly(serverDir: string, onlineMode: boolean): { onlineMode: boolean; enforceSecureProfile: boolean } {
    fs.mkdirSync(serverDir, { recursive: true });
    const propsPath = path.join(serverDir, 'server.properties');
    let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
    const upsert = (key: string, val: string) => {
        const re = new RegExp(`^${key}=.*$`, 'm');
        if (re.test(raw)) raw = raw.replace(re, `${key}=${val}`);
        else raw = `${raw.trimEnd()}${raw.trimEnd() ? '\n' : ''}${key}=${val}\n`;
    };
    upsert('online-mode', onlineMode ? 'true' : 'false');
    upsert('enforce-secure-profile', 'false');
    fs.writeFileSync(propsPath, raw);
    return { onlineMode, enforceSecureProfile: false };
}

router.get('/servers/:server/network/domains', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const [alloc, node, routing, activeMeta] = await Promise.all([
        db.queryOne<any>('SELECT ip, port, ip_alias FROM allocations WHERE id = ?', [server.allocation_id]),
        getNodeForServer(server.node_id),
        getRoutingSettings(false, getRequestHost(req)),
        getActivePlayDomainMeta(),
    ]);

    const port = Number(alloc?.port || 25565);
    const rawIp = String(alloc?.ip || '').trim();
    const usableIp = rawIp && rawIp !== '0.0.0.0' && rawIp !== '::' ? rawIp : null;
    const nodeHost = node?.fqdn && !['127.0.0.1', 'localhost', '0.0.0.0'].includes(String(node.fqdn).toLowerCase()) ? String(node.fqdn) : null;
    const targetHost = routing.targetHost || usableIp || nodeHost || '';
    const subFqdn = formatSubdomainFqdn(server.subdomain, routing.baseDomain);
    const rStatus = getMcRouterStatus();

    let boreEndpoint: string | null = null;
    let cfTunnelActive = false;
    let onlineMode: boolean | null = null;
    let legacyJars: string[] = [];
    let nodeOffline = false;

    if (isRemoteNode(node)) {
        boreEndpoint = getRemoteBoreEndpoint(server.uuid) || null;
        try {
            const remote = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${server.uuid}/resources`, undefined, {
                timeoutMs: 2500,
            });
            if (typeof remote?.online_mode === 'boolean') onlineMode = remote.online_mode;
            if (typeof remote?.bore_endpoint === 'string' && remote.bore_endpoint.trim()) {
                boreEndpoint = remote.bore_endpoint.trim().toLowerCase();
            }
        } catch {
            nodeOffline = true;
        }
        try {
            const mk = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${server.uuid}/minekube`, undefined, {
                timeoutMs: 2000,
            });
            if (mk?.installed && mk?.jarFile) legacyJars = [String(mk.jarFile)];
            if (mk?.cfTunnelActive) cfTunnelActive = true;
        } catch {}
    } else {
        const dir = processManager.getServerDir(server.uuid);
        const hints = getLiveServerNetworkHints(server.uuid, dir, null);
        boreEndpoint = hints.bore_endpoint || null;
        onlineMode = hints.online_mode;
        legacyJars = detectLocalLegacyConnectJars(dir);
        cfTunnelActive = Boolean(getMinekubeStatus(server.uuid, dir)?.cfTunnelActive);
    }

    const isDirectIpTarget = /^\d{1,3}(\.\d{1,3}){3}$/.test(targetHost);
    const effectiveRouterPort = routing.routerEnabled ? routing.routerPort : port;
    const primaryJoinAddress =
        server.custom_domain ||
        (subFqdn && effectiveRouterPort !== 25565 ? `${subFqdn}:${effectiveRouterPort}` : subFqdn) ||
        server.cf_tunnel_hostname ||
        boreEndpoint ||
        (targetHost ? `${targetHost}:${port}` : null);

    const effectiveCustomTarget = computeServerCustomDomainTarget(
        server.subdomain,
        routing.baseDomain,
        targetHost || activeMeta.target_host
    );

    res.json({
        subdomain: server.subdomain || null,
        subdomain_fqdn: subFqdn,
        custom_domain: server.custom_domain || null,
        custom_domain_target: server.custom_domain ? effectiveCustomTarget : null,
        custom_domain_cname_target: subFqdn,
        custom_domain_stored_target: server.custom_domain_target || null,
        custom_domain_target_updated_at: server.custom_domain_target_updated_at || activeMeta.switched_at || null,
        active_play_domain: {
            domain: activeMeta.domain || routing.baseDomain || null,
            label: activeMeta.label || null,
            target_host: targetHost || activeMeta.target_host || null,
            status: activeMeta.status || null,
            previous_domain: activeMeta.previous_domain || null,
            switched_at: activeMeta.switched_at || null,
        },
        cf_tunnel_hostname: server.cf_tunnel_hostname || null,
        cf_tunnel_active: cfTunnelActive,
        bore_endpoint: boreEndpoint,
        online_mode: onlineMode,
        primary_join_address: primaryJoinAddress,
        allocation: {
            ip: rawIp || '0.0.0.0',
            usable_ip: usableIp,
            port,
            alias: alloc?.ip_alias || null,
        },
        node: {
            id: node?.id || server.node_id,
            name: node?.name || `Node #${server.node_id}`,
            is_remote: isRemoteNode(node),
            offline: nodeOffline,
        },
        routing: {
            base_domain: routing.baseDomain || null,
            target_host: targetHost || null,
            target_is_ipv4: isDirectIpTarget,
            router_enabled: routing.routerEnabled,
            router_port: routing.routerPort,
            router_running: rStatus.running,
            router_error: rStatus.lastError || null,
            auto_dns_enabled: Boolean(routing.hasCfToken && routing.cfZoneId),
        },
        legacy_connect_jars: legacyJars,
    });
});

router.get('/servers/:server/subdomain/check', requireServerAccess(), async (req: Request, res: Response) => {
    const raw = String(req.query.subdomain ?? req.query.label ?? '');
    const result = await checkServerIdentityAvailable({
        subdomain: raw,
        excludeServerId: req.server!.id,
        reqHost: getRequestHost(req),
    });
    res.json(result);
});

router.put('/servers/:server/subdomain', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const raw = String(req.body?.subdomain ?? req.body?.label ?? '').trim();
    const check = await checkServerIdentityAvailable({
        subdomain: raw,
        excludeServerId: server.id,
        reqHost: getRequestHost(req),
    });
    if (!check.ok) {
        res.status(409).json({
            ...formatApiError(
                409,
                'SubdomainConflictException',
                check.message || 'That subdomain is already taken. Please choose another name.'
            ),
            conflictField: 'subdomain',
            suggestion: check.suggestion || null,
            label: check.label,
            baseDomain: check.baseDomain,
        });
        return;
    }

    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
    if (server.custom_domain) {
        const nextCustomTarget = computeServerCustomDomainTarget(check.label, check.baseDomain, null);
        await db.execute(
            'UPDATE servers SET subdomain = ?, custom_domain_target = ?, custom_domain_target_updated_at = ? WHERE id = ?',
            [check.label, nextCustomTarget, nowIso, server.id]
        );
    } else {
        await db.execute('UPDATE servers SET subdomain = ? WHERE id = ?', [check.label, server.id]);
    }
    invalidateMcRouterCache();

    const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
    const srvSync = await syncCloudflareSrvRecord({
        serverId: server.id,
        label: check.label,
        port: Number(alloc?.port || 25565),
        prevRecordId: server.cf_dns_record_id || null,
    }).catch(() => ({ synced: false }));

    await logActivity({
        event: 'server:network.subdomain',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: server.id,
        properties: { subdomain: check.label, fqdn: check.fqdn },
    });

    res.json({
        ok: true,
        subdomain: check.label,
        subdomain_fqdn: check.fqdn,
        baseDomain: check.baseDomain,
        cloudflareSynced: Boolean(srvSync?.synced),
    });
});

async function handleSaveCustomDomain(req: Request, res: Response) {
    const server = req.server!;
    const raw = String(req.body?.customDomain ?? req.body?.domain ?? '').trim();
    if (!raw) {
        await db.execute(
            'UPDATE servers SET custom_domain = NULL, custom_domain_target = NULL, custom_domain_target_updated_at = NULL WHERE id = ?',
            [server.id]
        );
        invalidateMcRouterCache();
        res.json({ ok: true, customDomain: null, target: null });
        return;
    }
    const check = await checkCustomDomainAvailable(raw, server.id);
    if (!check.ok) {
        res.status(409).json(
            formatApiError(
                409,
                'CustomDomainConflictException',
                check.message || 'This custom domain is invalid or already assigned to another server.'
            )
        );
        return;
    }
    const routing = await getRoutingSettings(false, getRequestHost(req));
    const autoTarget = computeServerCustomDomainTarget(server.subdomain, routing.baseDomain, routing.targetHost);
    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await db.execute(
        'UPDATE servers SET custom_domain = ?, custom_domain_target = ?, custom_domain_target_updated_at = ? WHERE id = ?',
        [check.domain, autoTarget, nowIso, server.id]
    );
    invalidateMcRouterCache();
    await logActivity({
        event: 'server:network.custom_domain',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'server',
        subjectId: server.id,
        properties: { custom_domain: check.domain, target: autoTarget },
    });
    res.json({ ok: true, customDomain: check.domain, target: autoTarget });
}

router.post('/servers/:server/network/custom-domain', requireServerAccess('file.update'), handleSaveCustomDomain);
router.post('/servers/:server/minekube/custom-domain', requireServerAccess('file.update'), handleSaveCustomDomain);

router.post('/servers/:server/network/verify-dns', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const [routing, activeMeta] = await Promise.all([
        getRoutingSettings(false, getRequestHost(req)),
        getActivePlayDomainMeta(),
    ]);
    const subFqdn = formatSubdomainFqdn(server.subdomain, routing.baseDomain);
    const hostname = String(
        req.body?.domain || req.body?.hostname || server.custom_domain || subFqdn || ''
    ).trim();
    if (!hostname) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'Enter a domain or subdomain to verify DNS.'));
        return;
    }
    const alloc = await db.queryOne<any>('SELECT ip, port FROM allocations WHERE id = ?', [server.allocation_id]);
    const expectedPort = routing.routerEnabled ? routing.routerPort : Number(alloc?.port || 25565);
    const expectedTargets = [
        ...(hostname.toLowerCase() !== (subFqdn || '').toLowerCase() && subFqdn ? [subFqdn] : []),
        ...(routing.targetHost ? [routing.targetHost] : []),
        ...(activeMeta.target_host ? [activeMeta.target_host] : []),
        ...(alloc?.ip && alloc.ip !== '0.0.0.0' && alloc.ip !== '127.0.0.1' ? [String(alloc.ip)] : []),
    ];
    const result = await verifyDomainDns(hostname, expectedPort, expectedTargets);
    res.json(result);
});

router.delete('/servers/:server/network/legacy-minekube', requireServerAccess('file.delete'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            await callRemoteNode(node!, 'DELETE', `/agent/servers/${server.uuid}/minekube`);
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
            return;
        }
    } else {
        const dir = processManager.getServerDir(server.uuid);
        for (const rel of detectLocalLegacyConnectJars(dir)) {
            await fs.promises.rm(path.join(dir, rel), { force: true }).catch(() => {});
        }
        await fs.promises.rm(path.join(dir, 'plugins', 'connect'), { recursive: true, force: true }).catch(() => {});
    }
    await db.execute('UPDATE servers SET minekub_enabled = 0, minekub_endpoint = NULL WHERE id = ?', [server.id]);
    res.json({ ok: true });
});

router.post('/servers/:server/network/cf-tunnel', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const rawToken = String(req.body?.token || '').trim();
    const tokMatch = rawToken.match(/(?:install|--token)\s+([A-Za-z0-9._-]{40,})/i) || rawToken.match(/([A-Za-z0-9_-]{40,}=*)/);
    const token = tokMatch ? tokMatch[1].trim() : rawToken;
    const hostname = String(req.body?.hostname || '').trim();
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        const cleanHost = hostname.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        await db.execute('UPDATE servers SET cf_tunnel_hostname = ? WHERE uuid = ?', [cleanHost || null, req.server!.uuid]);
        try {
            const out = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${req.server!.uuid}/minekube/cf-tunnel`, {
                token,
                hostname: cleanHost,
            });
            res.json({ ok: true, ...out });
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', `Hostname saved, but remote node "${node!.name}" is offline: ${(err as Error).message}`));
        }
        return;
    }
    const out = await startServerCfTunnel(req.server!.uuid, token, hostname);
    res.json({ ok: true, ...out });
});

router.delete('/servers/:server/network/cf-tunnel', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        await callRemoteNode(node!, 'DELETE', `/agent/servers/${req.server!.uuid}/minekube/cf-tunnel`).catch(() => {});
        await db.execute('UPDATE servers SET cf_tunnel_token = NULL WHERE uuid = ?', [req.server!.uuid]);
        res.status(204).end();
        return;
    }
    await stopServerCfTunnel(req.server!.uuid);
    res.status(204).end();
});

async function autoSyncBoreToCloudflareSrv(server: any, endpoint?: string | null, reqHost?: string | null) {
    const parsed = parseHostAndPort(endpoint || '');
    const sub = String(server?.subdomain || '').trim().toLowerCase();
    if (!parsed.host || !parsed.port || !sub) return { fqdn: null, dnsSynced: false, dnsError: undefined };
    const routing = await getRoutingSettings(false, reqHost);
    const fqdn = routing.baseDomain ? formatSubdomainFqdn(sub, routing.baseDomain) : null;
    if (!routing.cfApiToken || !routing.baseDomain) {
        return { fqdn, dnsSynced: false, dnsError: undefined };
    }
    const r = await syncCloudflareSrvRecord({
        serverId: Number(server.id),
        label: sub,
        port: parsed.port,
        prevRecordId: server.cf_dns_record_id || null,
        overrideTargetHost: parsed.host,
        overrideTargetPort: parsed.port,
    }).catch((err: Error) => ({ synced: false, error: err.message }));
    return { fqdn, dnsSynced: Boolean(r.synced), dnsError: r.error };
}

router.post('/servers/:server/network/bore', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
    const port = Number(alloc?.port || 25565);
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            const out = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${server.uuid}/minekube/bore`, { port });
            const ep = out?.endpoint || out?.address || null;
            const dns = await autoSyncBoreToCloudflareSrv(server, ep, getRequestHost(req));
            res.json({ ...out, ...dns });
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
        }
        return;
    }
    const out = await startCrackedBoreTunnel(server.uuid, port);
    const dns = await autoSyncBoreToCloudflareSrv(server, out?.endpoint, getRequestHost(req));
    res.json({ ...out, ...dns });
});

router.delete('/servers/:server/network/bore', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        await callRemoteNode(node!, 'DELETE', `/agent/servers/${server.uuid}/minekube/bore`).catch(() => {});
        res.status(204).end();
        return;
    }
    stopCrackedBoreTunnel(server.uuid);
    res.status(204).end();
});

router.post('/servers/:server/minekube/cf-tunnel', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const rawToken = String(req.body?.token || '').trim();
    // Auto-extract token if user pastes full `cloudflared service install <token>` or `--token <token>` command
    const tokMatch = rawToken.match(/(?:install|--token)\s+([A-Za-z0-9._-]{40,})/i) || rawToken.match(/([A-Za-z0-9_-]{40,}=*)/);
    const token = tokMatch ? tokMatch[1].trim() : rawToken;
    const hostname = String(req.body?.hostname || '').trim();
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        const cleanHost = hostname.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        await db.execute('UPDATE servers SET cf_tunnel_hostname = ? WHERE uuid = ?', [cleanHost || null, req.server!.uuid]);
        try {
            const out = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${req.server!.uuid}/minekube/cf-tunnel`, {
                token,
                hostname: cleanHost,
            });
            res.json({ ok: true, ...out });
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', `Hostname saved, but remote node "${node!.name}" is offline: ${(err as Error).message}`));
        }
        return;
    }
    const out = await startServerCfTunnel(req.server!.uuid, token, hostname);
    res.json({ ok: true, ...out });
});

router.delete('/servers/:server/minekube/cf-tunnel', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        await callRemoteNode(node!, 'DELETE', `/agent/servers/${req.server!.uuid}/minekube/cf-tunnel`).catch(() => {});
        await db.execute('UPDATE servers SET cf_tunnel_token = NULL WHERE uuid = ?', [req.server!.uuid]);
        res.status(204).end();
        return;
    }
    await stopServerCfTunnel(req.server!.uuid);
    res.status(204).end();
});

router.post('/servers/:server/minekube/bore', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const alloc = await db.queryOne<any>('SELECT port FROM allocations WHERE id = ?', [server.allocation_id]);
    const port = Number(alloc?.port || 25565);
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            const out = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${server.uuid}/minekube/bore`, { port });
            const ep = out?.endpoint || out?.address || null;
            const dns = await autoSyncBoreToCloudflareSrv(server, ep, getRequestHost(req));
            res.json({ ...out, ...dns });
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
        }
        return;
    }
    const out = await startCrackedBoreTunnel(server.uuid, port);
    const dns = await autoSyncBoreToCloudflareSrv(server, out?.endpoint, getRequestHost(req));
    res.json({ ...out, ...dns });
});

router.delete('/servers/:server/minekube/bore', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            await callRemoteNode(node!, 'DELETE', `/agent/servers/${server.uuid}/minekube/bore`);
        } catch {}
        res.status(204).end();
        return;
    }
    stopCrackedBoreTunnel(server.uuid);
    res.status(204).end();
});

// Legacy Minekube Connect install/token/repair endpoints removed in v4.1+
// (DELETE /servers/:server/minekube & DELETE /servers/:server/network/legacy-minekube remain
// available for optional manual cleanup of old plugins/connect*.jar files without touching worlds.)
const minekubeRemovedResponse = (_req: Request, res: Response) => {
    res.status(410).json(
        formatApiError(
            410,
            'MinekubeRemovedException',
            'Minekube Connect has been removed. Use Auto Subdomains, Custom Domains, or Direct TCP inside Network & Domains.'
        )
    );
};
router.post('/servers/:server/minekube', requireServerAccess('file.create'), minekubeRemovedResponse);
router.post('/servers/:server/minekube/token', requireServerAccess('file.update'), minekubeRemovedResponse);
router.post('/servers/:server/minekube/repair', requireServerAccess('file.update'), minekubeRemovedResponse);

router.delete('/servers/:server/minekube', requireServerAccess('file.delete'), async (req: Request, res: Response) => {
    const server = req.server!;
    const node = await getNodeForServer(server.node_id);
    if (isRemoteNode(node)) {
        try {
            await callRemoteNode(node!, 'DELETE', `/agent/servers/${server.uuid}/minekube`);
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', `Remote node "${node!.name}" is offline: ${(err as Error).message}`));
            return;
        }
        await db.execute('UPDATE servers SET minekub_enabled = 0, minekub_endpoint = NULL WHERE uuid = ?', [server.uuid]);
        res.status(204).end();
        return;
    }
    const serverDir = processManager.getServerDir(server.uuid);
    await removeMinekubeConnect(server.uuid, serverDir);
    res.status(204).end();
});

router.get('/servers/:server/plugins/search', requireServerAccess(), async (req: Request, res: Response) => {
    const server = req.server!;
    const egg = await db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
    const q = String(req.query.q || '');
    const sw = egg?.software_type || 'paper';
    try {
        const hits = await searchModrinthProjects(q, sw);
        res.json({ hits, software: sw });
    } catch (err) {
        res.status(502).json(formatApiError(502, 'ModrinthException', (err as Error).message));
    }
});

router.post('/servers/:server/plugins/install', requireServerAccess('file.create'), async (req: Request, res: Response) => {
    const server = req.server!;
    const projectId = String(req.body?.projectId || '').trim();
    if (!projectId) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'projectId is required.'));
        return;
    }
    const egg = await db.queryOne<any>('SELECT software_type FROM eggs WHERE id = ?', [server.egg_id]);
    const sw = egg?.software_type || 'paper';
    const mcVar = await db.queryOne<any>(
        `SELECT COALESCE(sv.variable_value, ev.default_value) AS val
         FROM egg_variables ev
         LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
         WHERE ev.egg_id = ? AND ev.env_variable = 'MINECRAFT_VERSION'`,
        [server.id, server.egg_id]
    );
    const node = await getNodeForServer(server.node_id);

    const versionId = req.body?.versionId ? String(req.body.versionId).trim() : undefined;
    try {
        if (isRemoteNode(node)) {
            const out = await callRemoteNode(node!, 'POST', `/agent/servers/${server.uuid}/plugins/install`, {
                projectId,
                software: sw,
                mcVersion: mcVar?.val,
                versionId,
            });
            res.json({ ok: true, ...out });
            return;
        }
        const serverDir = processManager.getServerDir(server.uuid);
        const out = await installModrinthProject(projectId, serverDir, sw, mcVar?.val, versionId);
        processManager.invalidateDiskCache(server.uuid);
        res.json({ ok: true, ...out });
    } catch (err) {
        res.status(500).json(formatApiError(500, 'PluginInstallException', (err as Error).message));
    }
});

router.get('/servers/:server/online-mode', requireServerAccess(), async (req: Request, res: Response) => {
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            const remote = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${req.server!.uuid}/online-mode`);
            res.json({ ...remote, nodeOffline: false, nodeName: node!.name });
        } catch {
            res.json({ onlineMode: null, nodeOffline: true, nodeName: node!.name });
        }
        return;
    }
    const serverDir = processManager.getServerDir(req.server!.uuid);
    const diagnostics = getMinekubeDiagnostics(serverDir);
    res.json({ onlineMode: diagnostics.onlineMode, diagnostics });
});

router.post('/servers/:server/online-mode', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const onlineMode = Boolean(req.body?.onlineMode);
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            const remote = await callRemoteNode<any>(node!, 'POST', `/agent/servers/${req.server!.uuid}/online-mode`, {
                onlineMode,
            });
            res.json(remote);
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
        }
        return;
    }
    const serverDir = processManager.getServerDir(req.server!.uuid);
    try {
        // Update server.properties cleanly (no legacy Minekube plugin config files created)
        const diagnostics = updateServerPropertiesOnlineModeOnly(serverDir, onlineMode);
        const state = processManager.getState(req.server!.uuid);
        res.json({
            ok: true,
            onlineMode,
            restartRequired: state === 'running' || state === 'starting',
            diagnostics,
        });
    } catch (err) {
        res.status(500).json(formatApiError(500, 'OnlineModeException', (err as Error).message));
    }
});

router.get('/servers/:server/motd', requireServerAccess(), async (req: Request, res: Response) => {
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            res.json(await callRemoteNode(node!, 'GET', `/agent/servers/${req.server!.uuid}/motd`));
        } catch {
            res.json({ motd: req.server!.name || 'A Minecraft Server', hasIcon: false });
        }
        return;
    }
    const serverDir = processManager.getServerDir(req.server!.uuid);
    const propsPath = path.join(serverDir, 'server.properties');
    let motd = req.server!.name || 'A Minecraft Server';
    try {
        if (fs.existsSync(propsPath)) {
            const m = fs.readFileSync(propsPath, 'utf8').match(/^motd=(.*)$/m);
            if (m) motd = m[1];
        }
    } catch {}
    res.json({ motd, hasIcon: fs.existsSync(path.join(serverDir, 'server-icon.png')) });
});

router.post('/servers/:server/motd', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    // Strip CR/LF to prevent server.properties newline injection (escape literal \n for 2-line MOTD)
    const motd = String(req.body?.motd ?? '')
        .replace(/\r?\n/g, '\\n')
        .trim()
        .slice(0, 512);
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            res.json(await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/motd`, { motd }));
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
        }
        return;
    }
    const serverDir = processManager.getServerDir(req.server!.uuid);
    const propsPath = path.join(serverDir, 'server.properties');
    try {
        let raw = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
        raw = /^motd=/m.test(raw) ? raw.replace(/^motd=.*$/m, `motd=${motd}`) : `${raw.trimEnd()}\nmotd=${motd}\n`;
        fs.writeFileSync(propsPath, raw);
        res.json({ ok: true, motd });
    } catch (err) {
        res.status(500).json(formatApiError(500, 'MotdException', (err as Error).message));
    }
});

router.get('/servers/:server/icon', requireServerAccess(), async (req: Request, res: Response) => {
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            const r = await callRemoteNode<{ dataUrl: string }>(node!, 'GET', `/agent/servers/${req.server!.uuid}/icon`);
            res.json(r);
        } catch {
            res.status(404).json({ error: 'No server icon' });
        }
        return;
    }
    const iconPath = path.join(processManager.getServerDir(req.server!.uuid), 'server-icon.png');
    if (!fs.existsSync(iconPath)) {
        res.status(404).json({ error: 'No server icon' });
        return;
    }
    const buf = fs.readFileSync(iconPath);
    res.json({ dataUrl: `data:image/png;base64,${buf.toString('base64')}` });
});

router.post('/servers/:server/icon', requireServerAccess('file.update'), async (req: Request, res: Response) => {
    const iconUrl = String(req.body?.iconUrl || req.body?.imageUrl || '').trim();
    const iconBase64 = String(req.body?.iconBase64 || req.body?.imageData || '').trim();
    if (!iconUrl && !iconBase64) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'iconUrl or iconBase64 is required'));
        return;
    }
    const node = await getNodeForServer(req.server!.node_id);
    if (isRemoteNode(node)) {
        try {
            res.json(
                await callRemoteNode(node!, 'POST', `/agent/servers/${req.server!.uuid}/icon`, {
                    iconUrl,
                    iconBase64,
                    imageUrl: iconUrl,
                    imageData: iconBase64,
                })
            );
        } catch (err) {
            res.status(502).json(formatApiError(502, 'RemoteNodeException', (err as Error).message));
        }
        return;
    }
    const serverDir = processManager.getServerDir(req.server!.uuid);
    const iconPath = path.join(serverDir, 'server-icon.png');
    try {
        let buf: Buffer;
        if (iconBase64) {
            const clean = iconBase64.includes(',') ? iconBase64.split(',')[1] : iconBase64;
            buf = Buffer.from(clean, 'base64');
            if (buf.length > 5 * 1024 * 1024) {
                res.status(400).json(formatApiError(400, 'ValidationException', 'Icon image exceeds 5 MB limit.'));
                return;
            }
        } else {
            // SSRF-safe + 5 MB streaming cap!
            const fetched = await safeFetchBuffer(iconUrl, {
                maxBytes: 5 * 1024 * 1024,
                timeoutMs: 15_000,
                allowedContentTypes: ['image/'],
            });
            buf = fetched.buffer;
        }
        await fs.promises.writeFile(iconPath, buf);
        res.json({ ok: true, size: buf.length });
    } catch (err) {
        res.status(400).json(formatApiError(400, 'IconException', (err as Error).message));
    }
});

router.get('/servers/:server/plugins/versions', requireServerAccess(), async (req: Request, res: Response) => {
    const projectId = String(req.query.projectId || '').trim();
    if (!projectId) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'projectId is required'));
        return;
    }
    try {
        const r = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version`, {
            headers: { 'User-Agent': 'AstroCloud/2.0' },
        });
        if (!r.ok) throw new Error(`Modrinth HTTP ${r.status}`);
        const list = (await r.json()) as any[];
        res.json({
            versions: list.slice(0, 20).map((v) => ({
                id: v.id,
                name: v.name || v.version_number,
                version_number: v.version_number,
                game_versions: v.game_versions || [],
                loaders: v.loaders || [],
            })),
        });
    } catch (err) {
        res.status(500).json(formatApiError(500, 'PluginVersionsException', (err as Error).message));
    }
});

export default router;
