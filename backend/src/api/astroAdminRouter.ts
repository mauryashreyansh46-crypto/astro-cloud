import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Request, Response, Router } from 'express';
import { config } from '../config/index';
import { db } from '../database/connection';
import { discoverJavaRuntimes } from '../minecraft/java';
import {
    ensureServerDirLinked,
    getStandardServerScanRoots,
    isValidDiskServerFolderName,
    sanitizeExtraScanRoot,
    scanRootsForDiskServers,
} from '../minecraft/minekub';
import { formatApiError, getRequestHost, isHttpsRequest, isSuperAdminUser, requireAdmin, requireSuperAdmin } from '../middleware/auth';
import { buildNodeBaseUrl, callRemoteNode, disconnectAgentTunnel, hasActiveAgentTunnel, isRemoteNode } from '../nodes/nodeBridge';
import { clampDelaySeconds, getBootRecoverySummary, runAllNodesBootRecovery } from '../processes/bootRecovery';
import { processManager } from '../processes/ServerProcessManager';
import { logActivity } from '../services/activityService';
import { botManager } from '../services/botManager';
import { invalidateBrandCache } from '../utils/branding';
import { getMcRouterStatus, invalidateMcRouterCache, syncMcRouterFromSettings } from '../network/mcSubdomainRouter';
import {
    activatePlayDomain,
    addPlayDomain,
    deletePlayDomain,
    ensureInitialPlayDomain,
    listPlayDomains,
    syncAllCustomDomainTargets,
    updatePlayDomain,
    verifyPlayDomainDns,
} from '../network/playDomains';
import {
    allocateUniqueSubdomainForRecovery,
    checkServerIdentityAvailable,
    deleteCloudflareSrvRecord,
    formatSubdomainFqdn,
    getRoutingSettings,
    invalidateRoutingSettingsCache,
    parseHostAndPort,
    saveRoutingSetting,
    syncAllServerCloudflareDns,
    syncCloudflareSrvRecord,
} from '../network/subdomains';
import { encryptSecret, maskToken, safeEqual } from '../utils/crypto';
import { invalidateSiteSettingsCache } from './spaRouter';

export const nodeAgentRouter = Router();

nodeAgentRouter.post('/heartbeat', async (req: Request, res: Response) => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) {
        res.status(401).json(formatApiError(401, 'Unauthorized', 'Missing agent bearer token.'));
        return;
    }
    const raw = auth.slice(7).trim();
    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0) {
        res.status(401).json(formatApiError(401, 'Unauthorized', 'Malformed agent token.'));
        return;
    }
    const tokenId = raw.slice(0, dotIdx);
    const tokenSecret = raw.slice(dotIdx + 1);
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE daemon_token_id = ?', [tokenId]);
    if (!node || !safeEqual(String(node.daemon_token || ''), tokenSecret)) {
        res.status(401).json(formatApiError(401, 'Unauthorized', 'Invalid node credentials.'));
        return;
    }

    const version = String(req.body?.version || '4.0.0-astro-node').slice(0, 64);
    const systemInfo = req.body?.systemInfo ? JSON.stringify(req.body.systemInfo) : null;
    await db.execute(
        'UPDATE nodes SET last_heartbeat_at = CURRENT_TIMESTAMP, agent_version = ?, system_info = ? WHERE id = ?',
        [version, systemInfo, node.id]
    );
    res.json({ ok: true, nodeId: node.id, name: node.name });
});

const router = Router();
router.use(requireAdmin);

function buildPanelOrigin(req: Request): string {
    const proto = isHttpsRequest(req) ? 'https' : 'http';
    return `${proto}://${getRequestHost(req)}`;
}

function buildJoinCommand(panelUrl: string, node: any): string {
    // Save credentials into .env.node (chmod 600), start PM2 astro-node, and enable OS boot auto-restart + watchdog
    const sq = (s: string) => `'${String(s).replace(/'/g, "'\\''")}'`;
    const envLines = [
        `PANEL_URL=${panelUrl}`,
        `NODE_TOKEN_ID=${node.daemon_token_id}`,
        `NODE_TOKEN=${node.daemon_token}`,
        `NODE_PORT=${node.daemonListen || 8080}`,
        `NODE_SELF_HEAL_SERVERS=true`,
    ].join('\\n');
    return `export PATH="$PWD/runtime/node/bin:$PWD/runtime/bin:$PATH" && printf ${sq(envLines + '\\n')} > .env.node && chmod 600 .env.node && (pm2 delete astro-node 2>/dev/null || true) && pm2 start ecosystem.config.cjs --only astro-node --update-env && pm2 save --force && bash scripts/setup-autostart.sh --node`;
}

router.get('/overview', async (_req: Request, res: Response) => {
    const [serversCnt, usersCnt, pendingCnt, nodesCnt, allocCnt, javaRuntimes] = await Promise.all([
        db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM servers'),
        db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users'),
        db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM users WHERE account_status = 'pending'"),
        db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM nodes'),
        db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM allocations'),
        discoverJavaRuntimes(),
    ]);

    res.json({
        appName: config.appName,
        appVersion: config.appVersion,
        nodeVersion: process.version,
        dbDriver: db.getDriver(),
        stats: {
            servers: Number(serversCnt?.cnt || 0),
            users: Number(usersCnt?.cnt || 0),
            pendingUsers: Number(pendingCnt?.cnt || 0),
            nodes: Number(nodesCnt?.cnt || 0),
            allocations: Number(allocCnt?.cnt || 0),
        },
        javaRuntimes,
    });
});

// =========================================================================
// Users & Registration Approval
// =========================================================================

router.get('/users', async (_req: Request, res: Response) => {
    const users = await db.query<any>(
        `SELECT u.id, u.uuid, u.username, u.email, u.name_first, u.name_last, u.root_admin, u.super_admin,
                u.account_status, u.approved_at, u.theme_preference, u.created_at,
                (SELECT COUNT(*) FROM servers s WHERE s.owner_id = u.id) AS servers_count
         FROM users u
         ORDER BY u.super_admin DESC, CASE WHEN u.account_status = 'pending' THEN 0 ELSE 1 END, u.id DESC`
    );
    res.json({ users });
});

router.post('/users/:id/approve', async (req: Request, res: Response) => {
    await db.execute(
        "UPDATE users SET account_status = 'approved', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE id = ?",
        [req.user!.id, req.params.id]
    );
    await logActivity({
        event: 'admin:user.approve',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'user',
        subjectId: Number(req.params.id),
    });
    res.json({ ok: true });
});

router.post('/users/:id/reject', async (req: Request, res: Response) => {
    if (Number(req.params.id) === req.user!.id) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Cannot reject your own admin account.'));
        return;
    }
    const target = await db.queryOne<{ super_admin?: number; root_admin?: number }>(
        'SELECT super_admin, root_admin FROM users WHERE id = ?',
        [req.params.id]
    );
    if (!target) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'User not found.'));
        return;
    }
    if (target.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Protected Super Admin cannot be rejected or suspended.'));
        return;
    }
    if (target.root_admin && !isSuperAdminUser(req.user)) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only the Super Admin can reject another administrator.'));
        return;
    }
    await db.execute("UPDATE users SET account_status = 'rejected' WHERE id = ?", [req.params.id]);
    await db.execute('DELETE FROM sessions WHERE user_id = ?', [req.params.id]);
    await logActivity({
        event: 'admin:user.reject',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'user',
        subjectId: Number(req.params.id),
    });
    res.json({ ok: true });
});

router.post('/users/:id/toggle-admin', async (req: Request, res: Response) => {
    if (Number(req.params.id) === req.user!.id) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Cannot change your own admin role.'));
        return;
    }
    const u = await db.queryOne<{ root_admin: number; super_admin: number }>('SELECT root_admin, super_admin FROM users WHERE id = ?', [req.params.id]);
    if (!u) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'User not found.'));
        return;
    }
    if (u.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Super Admin can only be removed via the VPS installer.'));
        return;
    }
    if (u.root_admin && !isSuperAdminUser(req.user)) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only the Super Admin can demote another administrator.'));
        return;
    }
    const nextAdmin = u.root_admin ? 0 : 1;
    await db.execute('UPDATE users SET root_admin = ? WHERE id = ?', [nextAdmin, req.params.id]);
    res.json({ ok: true, root_admin: Boolean(nextAdmin) });
});

router.post('/users', async (req: Request, res: Response) => {
    const body = req.body || {};
    const username = String(body.username || '').trim();
    const email = String(body.email || '').trim();
    const name_first = String(body.name_first || body.first_name || username || '').trim();
    const name_last = String(body.name_last || body.last_name || 'User').trim();
    const password = String(body.password || '');
    const root_admin = body.root_admin;
    if (!username || !email || !password || password.length < 8) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Username, email, and min 8 char password required.'));
        return;
    }
    const existing = await db.queryOne('SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?', [
        String(username).trim().toLowerCase(),
        String(email).trim().toLowerCase(),
    ]);
    if (existing) {
        res.status(409).json(formatApiError(409, 'ConflictHttpException', 'Username or email already exists.'));
        return;
    }
    const hash = await bcrypt.hash(String(password), 10);
    const ins = await db.execute(
        `INSERT INTO users (uuid, username, email, name_first, name_last, password, language, root_admin, gravatar, account_status, approved_at, approved_by)
         VALUES (?, ?, ?, ?, ?, ?, 'en', ?, 1, 'approved', CURRENT_TIMESTAMP, ?)`,
        [
            crypto.randomUUID(),
            String(username).trim().toLowerCase(),
            String(email).trim().toLowerCase(),
            String(name_first).trim(),
            String(name_last).trim(),
            hash,
            root_admin ? 1 : 0,
            req.user!.id,
        ]
    );
    res.status(201).json({ ok: true, id: ins.insertId });
});

router.delete('/users/:id', async (req: Request, res: Response) => {
    if (Number(req.params.id) === req.user!.id) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Cannot delete your own account.'));
        return;
    }
    const target = await db.queryOne<{ super_admin?: number; root_admin?: number }>(
        'SELECT super_admin, root_admin FROM users WHERE id = ?',
        [req.params.id]
    );
    if (!target) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'User not found.'));
        return;
    }
    if (target.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Protected Super Admin account cannot be deleted.'));
        return;
    }
    if (target.root_admin && !isSuperAdminUser(req.user)) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only the Super Admin can delete another administrator.'));
        return;
    }
    const owned = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM servers WHERE owner_id = ?', [req.params.id]);
    if (Number(owned?.cnt || 0) > 0) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Delete or reassign user servers first.'));
        return;
    }
    await db.execute('DELETE FROM sessions WHERE user_id = ?', [req.params.id]);
    await db.execute('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

router.post('/users/:id/reset-password', async (req: Request, res: Response) => {
    const target = await db.queryOne<{ id: number; super_admin?: number; root_admin?: number }>(
        'SELECT id, super_admin, root_admin FROM users WHERE id = ?',
        [req.params.id]
    );
    if (!target) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'User not found.'));
        return;
    }
    if (target.super_admin && target.id !== req.user!.id) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Protected Super Admin password cannot be changed by another user.'));
        return;
    }
    if (target.root_admin && target.id !== req.user!.id && !isSuperAdminUser(req.user)) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only the Super Admin can reset another admin password.'));
        return;
    }
    const newPassword = String(req.body?.password || '');
    if (newPassword.length < 8) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Password must be at least 8 characters.'));
        return;
    }
    const hash = await bcrypt.hash(newPassword, 10);
    await db.execute('UPDATE users SET password = ? WHERE id = ?', [hash, target.id]);
    await db.execute('DELETE FROM sessions WHERE user_id = ?', [target.id]);
    res.json({ ok: true });
});

// =========================================================================
// Multi-Node Management & Allocations
// =========================================================================

router.get('/nodes', async (req: Request, res: Response) => {
    const nodes = await db.query<any>(
        `SELECT n.id, n.uuid, n.public, n.name, n.description, n.location_id, n.fqdn, n.scheme,
                n.behind_proxy, n.maintenance_mode, n.memory, n.memory_overallocate, n.disk, n.disk_overallocate,
                n.upload_size, n.daemon_token_id, n.daemon_token, n.daemonListen, n.daemonSFTP, n.daemonBase,
                n.node_type, n.last_heartbeat_at, n.agent_version, n.system_info, n.created_at,
                l.short AS location_short,
                (SELECT COUNT(*) FROM servers s WHERE s.node_id = n.id) AS servers_count,
                (SELECT COUNT(*) FROM allocations a WHERE a.node_id = n.id) AS allocations_count
         FROM nodes n
         LEFT JOIN locations l ON l.id = n.location_id
         ORDER BY n.id ASC`
    );
    const enriched = nodes.map((n) => {
        let sysInfo: any = null;
        try {
            sysInfo = n.system_info ? JSON.parse(n.system_info) : null;
        } catch {
            sysInfo = null;
        }
        const hbRaw = (n.last_heartbeat_at as unknown) instanceof Date
            ? (n.last_heartbeat_at as unknown as Date).toISOString()
            : n.last_heartbeat_at
              ? String(n.last_heartbeat_at)
              : '';
        const hbMs = hbRaw
            ? new Date(hbRaw.includes('T') ? hbRaw : hbRaw.replace(' ', 'T') + 'Z').getTime()
            : 0;
        const tunnelConnected = hasActiveAgentTunnel(n.id);
        const online = n.id === 1 || tunnelConnected || (hbMs > 0 && Date.now() - hbMs < 45_000);
        // Never leak raw daemon_token in GET /nodes list responses; use explicit POST /nodes/:id/reveal-token
        const { daemon_token, ...safeNode } = n;
        return {
            ...safeNode,
            daemon_token_masked: maskToken(daemon_token),
            tunnelConnected,
            online,
            system_info: sysInfo,
        };
    });
    const locations = await db.query<any>('SELECT * FROM locations ORDER BY id ASC');
    res.json({ nodes: enriched, locations });
});

router.post('/nodes/:id/reveal-token', async (req: Request, res: Response) => {
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [req.params.id]);
    if (!node) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Node not found.'));
        return;
    }
    await logActivity({
        event: 'admin:node.reveal-token',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'node',
        subjectId: node.id,
    });
    res.json({
        ok: true,
        daemon_token_id: node.daemon_token_id,
        daemon_token: node.daemon_token,
        joinCommand: node.id === 1 ? null : buildJoinCommand(buildPanelOrigin(req), node),
    });
});

router.post('/nodes/:id/rotate-token', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [id]);
    if (!node) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Node not found.'));
        return;
    }
    const newTokenId = crypto.randomBytes(8).toString('hex');
    const newToken = crypto.randomBytes(32).toString('hex');
    await db.execute('UPDATE nodes SET daemon_token_id = ?, daemon_token = ? WHERE id = ?', [newTokenId, newToken, id]);
    disconnectAgentTunnel(id);
    const updated = { ...node, daemon_token_id: newTokenId, daemon_token: newToken };
    await logActivity({
        event: 'admin:node.rotate-token',
        ip: req.ip,
        actorId: req.user!.id,
        subjectType: 'node',
        subjectId: id,
    });
    res.json({
        ok: true,
        daemon_token_id: newTokenId,
        daemon_token: newToken,
        joinCommand: id === 1 ? null : buildJoinCommand(buildPanelOrigin(req), updated),
    });
});

router.post('/nodes', async (req: Request, res: Response) => {
    const { name, description, fqdn, scheme, daemonListen, memory, disk, location_id, ports_range, alloc_ip, daemon_token_id, daemon_token } = req.body || {};
    if (!name || !fqdn) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Node name and FQDN/IP are required.'));
        return;
    }

    const tokenId = String(daemon_token_id || '').trim() || crypto.randomBytes(8).toString('hex');
    const tokenSecret = String(daemon_token || '').trim() || crypto.randomBytes(32).toString('hex');
    const nodeUuid = crypto.randomUUID();
    const locId = Number(location_id || 1);

    const ins = await db.execute(
        `INSERT INTO nodes (
            uuid, public, name, description, location_id, fqdn, scheme, behind_proxy,
            maintenance_mode, memory, memory_overallocate, disk, disk_overallocate,
            upload_size, daemon_token_id, daemon_token, daemonListen, daemonSFTP, daemonBase, node_type
        ) VALUES (?, 1, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, 0, 100, ?, ?, ?, 2022, './storage/node-servers', 'remote')`,
        [
            nodeUuid,
            String(name).trim(),
            String(description || 'Remote Astro-Node VPS').trim(),
            locId,
            String(fqdn).trim(),
            scheme === 'https' ? 'https' : 'http',
            Math.max(512, Number(memory || 8192)),
            Math.max(1024, Number(disk || 51200)),
            tokenId,
            tokenSecret,
            Number(daemonListen || 8080),
        ]
    );

    const nodeId = ins.insertId;
    const ip = String(alloc_ip || '0.0.0.0').trim();
    const rangeStr = String(ports_range || '25565-25575').trim();
    const ports: number[] = [];
    for (const part of rangeStr.split(',')) {
        const t = part.trim();
        if (t.includes('-')) {
            const [s, e] = t.split('-').map(Number);
            if (Number.isInteger(s) && Number.isInteger(e) && e >= s && e - s <= 100) {
                for (let p = s; p <= e; p++) ports.push(p);
            }
        } else {
            const p = Number(t);
            if (Number.isInteger(p) && p >= 1024 && p <= 65535) ports.push(p);
        }
    }
    for (const port of ports) {
        await db.execute('INSERT INTO allocations (node_id, ip, port, notes) VALUES (?, ?, ?, ?)', [
            nodeId,
            ip,
            port,
            port === 25565 ? 'Primary Node Port' : null,
        ]);
    }

    const created = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [nodeId]);
    res.status(201).json({
        ok: true,
        node: created,
        joinCommand: buildJoinCommand(buildPanelOrigin(req), created),
    });
});

router.put('/nodes/:id/fqdn', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const fqdn = String(req.body?.fqdn || '').trim();
    const scheme = req.body?.scheme === 'https' ? 'https' : 'http';
    const daemonListen = Number(req.body?.daemonListen || 8080);
    if (!fqdn) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'fqdn is required.'));
        return;
    }
    await db.execute('UPDATE nodes SET fqdn = ?, scheme = ?, daemonListen = ? WHERE id = ?', [fqdn, scheme, daemonListen, id]);
    res.json({ ok: true });
});

router.delete('/nodes/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (id === 1) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Cannot delete the built-in Local Node.'));
        return;
    }
    const cnt = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM servers WHERE node_id = ?', [id]);
    if (Number(cnt?.cnt || 0) > 0) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Move or delete servers on this node first.'));
        return;
    }
    await db.execute('DELETE FROM nodes WHERE id = ?', [id]);
    res.json({ ok: true });
});

router.get('/nodes/:id/allocations', async (req: Request, res: Response) => {
    const allocations = await db.query<any>(
        `SELECT a.*, s.name AS server_name
         FROM allocations a
         LEFT JOIN servers s ON s.id = a.server_id
         WHERE a.node_id = ?
         ORDER BY a.port ASC`,
        [req.params.id]
    );
    res.json({ allocations });
});

router.post('/nodes/:id/allocations', async (req: Request, res: Response) => {
    const nodeId = Number(req.params.id);
    const ip = String(req.body?.ip || '0.0.0.0').trim();
    const ipAlias = req.body?.ip_alias ? String(req.body.ip_alias).trim() : null;
    const portsRaw = String(req.body?.ports || '').trim();
    const ports: number[] = [];
    for (const part of portsRaw.split(',')) {
        const t = part.trim();
        if (t.includes('-')) {
            const [s, e] = t.split('-').map(Number);
            if (Number.isInteger(s) && Number.isInteger(e) && e >= s && e - s <= 100) {
                for (let p = s; p <= e; p++) ports.push(p);
            }
        } else {
            const p = Number(t);
            if (Number.isInteger(p) && p >= 1024 && p <= 65535) ports.push(p);
        }
    }
    let added = 0;
    for (const port of ports) {
        const exists = await db.queryOne('SELECT id FROM allocations WHERE node_id = ? AND ip = ? AND port = ?', [
            nodeId,
            ip,
            port,
        ]);
        if (!exists) {
            await db.execute('INSERT INTO allocations (node_id, ip, ip_alias, port) VALUES (?, ?, ?, ?)', [
                nodeId,
                ip,
                ipAlias,
                port,
            ]);
            added++;
        }
    }
    res.json({ ok: true, added });
});

// =========================================================================
// Multi-Node Server Management
// =========================================================================

router.get('/servers', async (req: Request, res: Response) => {
    const [servers, nodes, eggs, users, freeAllocations, routing] = await Promise.all([
        db.query<any>(
            `SELECT s.*,
                    u.username AS owner_username,
                    u.email AS owner_email,
                    COALESCE(e.name, 'Paper') AS egg_name,
                    COALESCE(e.software_type, 'paper') AS software_type,
                    n.name AS node_name,
                    a.ip,
                    a.port
             FROM servers s
             LEFT JOIN users u ON u.id = s.owner_id
             LEFT JOIN eggs e ON e.id = s.egg_id
             LEFT JOIN nodes n ON n.id = s.node_id
             LEFT JOIN allocations a ON a.id = s.allocation_id
             ORDER BY s.id DESC`
        ),
        db.query<any>('SELECT id, name, fqdn, node_type FROM nodes ORDER BY id ASC'),
        db.query<any>('SELECT id, name, software_type, nest_id FROM eggs ORDER BY id ASC'),
        db.query<any>("SELECT id, username, email, account_status FROM users WHERE account_status = 'approved' OR root_admin = 1 ORDER BY id ASC"),
        db.query<any>('SELECT * FROM allocations WHERE server_id IS NULL ORDER BY node_id ASC, port ASC'),
        getRoutingSettings(false, getRequestHost(req)),
    ]);
    const enriched = servers.map((s) => ({
        ...s,
        subdomain_fqdn: formatSubdomainFqdn(s.subdomain, routing.baseDomain),
        minekub_enabled: 0,
        minekub_endpoint: null,
    }));
    res.json({
        servers: enriched,
        nodes,
        eggs,
        users,
        freeAllocations,
        routing: {
            baseDomain: routing.baseDomain,
            targetHost: routing.targetHost,
            routerEnabled: routing.routerEnabled,
            routerPort: routing.routerPort,
            autoSubdomain: routing.autoSubdomain,
        },
    });
});

// Live check if a server name / subdomain is unique & valid before creating a server
router.get('/servers/subdomain/check', async (req: Request, res: Response) => {
    const name = req.query.name !== undefined ? String(req.query.name) : undefined;
    const subdomain = req.query.subdomain !== undefined ? String(req.query.subdomain) : undefined;
    const excludeId = req.query.excludeId ? Number(req.query.excludeId) : undefined;
    const result = await checkServerIdentityAvailable({
        name,
        subdomain,
        excludeServerId: Number.isFinite(excludeId) ? excludeId : undefined,
        reqHost: getRequestHost(req),
    });
    res.json(result);
});

// Scan Local Node + all connected Remote WS Nodes for unlinked server folders on disk (zero-data-loss recovery!)
router.get('/servers/discover', async (req: Request, res: Response) => {
    const rawExtraPath = typeof req.query?.extraPath === 'string' ? req.query.extraPath.trim() : '';
    const extraPath = sanitizeExtraScanRoot(rawExtraPath);
    if (rawExtraPath && !extraPath) {
        res.status(422).json(
            formatApiError(
                422,
                'ValidationException',
                'Custom scan path must be a safe absolute directory path (system dirs like /, /etc, /proc, /sys are blocked).'
            )
        );
        return;
    }

    const [existingRows, nodes, eggs, users] = await Promise.all([
        db.query<any>('SELECT id, uuid, uuidShort, name, node_id, owner_id, egg_id FROM servers'),
        db.query<any>('SELECT * FROM nodes ORDER BY id ASC'),
        db.query<any>('SELECT id, name, software_type FROM eggs ORDER BY id ASC'),
        db.query<any>('SELECT id, username, email, root_admin FROM users ORDER BY id ASC'),
    ]);

    const byUuid = new Map<string, any>();
    for (const s of existingRows) {
        byUuid.set(String(s.uuid).toLowerCase(), s);
    }
    const nodeIds = new Set(nodes.map((n) => Number(n.id)));
    const eggIds = new Set(eggs.map((e) => Number(e.id)));
    const userIds = new Set(users.map((u) => Number(u.id)));

    const orphanDbServers = existingRows.filter(
        (s) => !nodeIds.has(Number(s.node_id)) || !eggIds.has(Number(s.egg_id)) || !userIds.has(Number(s.owner_id))
    );

    const discovered: any[] = [];
    const offlineNodes: Array<{ id: number; name: string; error: string }> = [];

    // 1. Scan Local Node storage roots (+ optional custom extraPath)
    const localNode = nodes.find((n) => Number(n.id) === 1) || nodes[0];
    const localNodeId = Number(localNode?.id || 1);
    const localNodeName = localNode?.name || 'Local Node';
    const localRoots = getStandardServerScanRoots(config.paths.serversDir, process.cwd(), extraPath);
    const existingLocalRoots = localRoots.filter((r) => fs.existsSync(r));
    for (const item of scanRootsForDiskServers(localRoots)) {
        const linked = byUuid.get(item.uuid.toLowerCase()) || null;
        discovered.push({
            ...item,
            nodeId: localNodeId,
            nodeName: localNodeName,
            inPrimaryDir: path.resolve(item.sourceRoot) === path.resolve(config.paths.serversDir),
            running: processManager.getState(item.uuid) !== 'offline',
            alreadyLinked: Boolean(linked),
            linkedServer: linked ? { id: linked.id, name: linked.name, node_id: linked.node_id } : null,
        });
    }

    // 2. Scan every Remote Node over Reverse WS Tunnel / HTTP agent
    const remoteQuery = extraPath ? `?extraPath=${encodeURIComponent(extraPath)}` : '';
    const remoteNodes = nodes.filter((n) => isRemoteNode(n));
    await Promise.all(
        remoteNodes.map(async (node) => {
            try {
                const resp = await callRemoteNode<{ servers?: any[]; serversDir?: string }>(
                    node,
                    'GET',
                    `/agent/servers/discover${remoteQuery}`,
                    undefined,
                    { timeoutMs: 15_000 }
                );
                const list = Array.isArray(resp?.servers) ? resp.servers : [];
                for (const item of list) {
                    const linked = byUuid.get(String(item.uuid || '').toLowerCase()) || null;
                    discovered.push({
                        ...item,
                        nodeId: Number(node.id),
                        nodeName: node.name,
                        alreadyLinked: Boolean(linked),
                        linkedServer: linked ? { id: linked.id, name: linked.name, node_id: linked.node_id } : null,
                    });
                }
            } catch (err) {
                offlineNodes.push({ id: Number(node.id), name: node.name, error: (err as Error).message });
            }
        })
    );

    discovered.sort((a, b) => Number(a.alreadyLinked) - Number(b.alreadyLinked) || (b.sizeBytes || 0) - (a.sizeBytes || 0));

    res.json({
        ok: true,
        discovered,
        unlinkedCount: discovered.filter((d) => !d.alreadyLinked && !d.isEmpty).length,
        orphanDbServers,
        offlineNodes,
        extraPath: extraPath || null,
        scannedLocalRoots: existingLocalRoots,
        users,
        nodes: nodes.map((n) => ({ id: n.id, name: n.name, node_type: n.node_type })),
    });
});

// Re-link 1 or more discovered disk servers back into DB with ZERO file deletion!
router.post('/servers/import-disk', async (req: Request, res: Response) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const defaultOwnerId = Number(req.body?.owner_id || req.user!.id);
    const defaultMemory = Math.max(256, Number(req.body?.memory ?? 2048));
    const defaultDisk = Math.max(1024, Number(req.body?.disk ?? 10240));
    const defaultCpu = Math.max(0, Number(req.body?.cpu ?? 0));

    if (items.length === 0) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Select at least one discovered server folder to import.'));
        return;
    }

    const owner = await db.queryOne<any>('SELECT id FROM users WHERE id = ?', [defaultOwnerId]);
    const safeOwnerId = owner ? Number(owner.id) : req.user!.id;
    const allEggs = await db.query<any>('SELECT * FROM eggs ORDER BY id ASC');
    const fallbackEgg = allEggs.find((e) => String(e.software_type).toLowerCase() === 'paper') || allEggs[0];
    if (!fallbackEgg) {
        res.status(500).json(formatApiError(500, 'ConfigurationException', 'No Minecraft software eggs found in database. Run seeders first.'));
        return;
    }

    const imported: Array<{ id: number; uuid: string; name: string; nodeId: number; port: number; minekubEndpoint: string | null }> = [];
    const skipped: Array<{ uuid: string; reason: string }> = [];

    for (const raw of items) {
        const uuid = String(raw?.uuid || '').trim();
        if (!isValidDiskServerFolderName(uuid)) {
            skipped.push({ uuid: uuid || 'invalid', reason: 'Invalid folder name' });
            continue;
        }
        const exists = await db.queryOne<any>('SELECT id, name FROM servers WHERE uuid = ?', [uuid]);
        if (exists) {
            skipped.push({ uuid, reason: `Already linked as "${exists.name}"` });
            continue;
        }
        const nodeId = Number(raw?.nodeId || 1);
        const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [nodeId]);
        if (!node) {
            skipped.push({ uuid, reason: `Node #${nodeId} does not exist` });
            continue;
        }

        // Choose a unique uuidShort
        let uuidShort = uuid.split('-')[0].slice(0, 8);
        const shortClash = await db.queryOne<any>('SELECT id FROM servers WHERE uuidShort = ?', [uuidShort]);
        if (shortClash) {
            uuidShort = crypto.randomBytes(4).toString('hex');
        }

        const sw = String(raw?.software || 'paper').toLowerCase();
        const egg = allEggs.find((e) => String(e.software_type || '').toLowerCase() === sw) || fallbackEgg;
        const desiredPort = Number(raw?.port || 25565);
        const validDesired = Number.isInteger(desiredPort) && desiredPort >= 1024 && desiredPort <= 65535 ? desiredPort : 25565;

        // Reuse free matching allocation on node, otherwise pick next free allocation, otherwise auto-create one!
        let alloc =
            (await db.queryOne<any>(
                'SELECT * FROM allocations WHERE node_id = ? AND port = ? AND server_id IS NULL LIMIT 1',
                [nodeId, validDesired]
            )) ||
            (await db.queryOne<any>(
                'SELECT * FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port ASC LIMIT 1',
                [nodeId]
            ));

        if (!alloc) {
            const usedPorts = new Set(
                (await db.query<{ port: number }>('SELECT port FROM allocations WHERE node_id = ?', [nodeId])).map((r) => Number(r.port))
            );
            let pick = validDesired;
            while (usedPorts.has(pick) && pick < 65500) pick++;
            const insAlloc = await db.execute('INSERT INTO allocations (node_id, ip, port, notes) VALUES (?, ?, ?, ?)', [
                nodeId,
                '0.0.0.0',
                pick,
                'Auto-assigned during server recovery',
            ]);
            alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ?', [insAlloc.insertId]);
        }

        const itemOwnerId = raw?.owner_id ? Number(raw.owner_id) : safeOwnerId;
        const srvName = String(raw?.name || raw?.suggestedName || `Recovered ${uuidShort}`).trim().slice(0, 120);
        const memory = Math.max(256, Number(raw?.memory ?? defaultMemory));
        const disk = Math.max(1024, Number(raw?.disk ?? defaultDisk));
        const cpu = Math.max(0, Number(raw?.cpu ?? defaultCpu));
        const mkEp =
            typeof raw?.minekubEndpoint === 'string' && raw.minekubEndpoint.trim()
                ? raw.minekubEndpoint.trim().toLowerCase().slice(0, 190)
                : null;

        // If discovered in a legacy or custom admin-scanned folder outside primary servers dir, create a zero-copy symlink so world/plugins load immediately!
        const sourceRoot = typeof raw?.sourceRoot === 'string' && raw.sourceRoot.trim() ? raw.sourceRoot.trim() : null;
        const safeSourceRoot = sanitizeExtraScanRoot(sourceRoot);
        if (safeSourceRoot) {
            if (isRemoteNode(node)) {
                await callRemoteNode(
                    node,
                    'POST',
                    '/agent/servers/link-disk',
                    { uuid, sourceRoot: safeSourceRoot, extraRoot: safeSourceRoot },
                    { timeoutMs: 8000 }
                ).catch(() => {});
            } else {
                ensureServerDirLinked(config.paths.serversDir, uuid, safeSourceRoot, safeSourceRoot);
            }
        }

        const recoveredSub = await allocateUniqueSubdomainForRecovery(srvName, uuidShort);
        const ins = await db.execute(
            `INSERT INTO servers (
                uuid, uuidShort, node_id, name, subdomain, description, status, skip_scripts, owner_id,
                memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id,
                startup, image, allocation_limit, database_limit, backup_limit,
                minekub_enabled, minekub_endpoint, installed_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, 0, ?, 500, ?, 0, ?, ?, ?, ?, 'java:auto', 2, 0, 5, 0, NULL, CURRENT_TIMESTAMP)`,
            [
                uuid,
                uuidShort,
                nodeId,
                srvName,
                recoveredSub,
                'Recovered from disk with existing world & plugin files intact',
                itemOwnerId,
                memory,
                disk,
                cpu,
                alloc.id,
                egg.nest_id,
                egg.id,
                String(egg.startup || 'java -Xms128M -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}'),
            ]
        );
        const serverId = ins.insertId;
        invalidateMcRouterCache();
        void syncCloudflareSrvRecord({ serverId, label: recoveredSub, port: Number(alloc.port || 25565) }).catch(() => {});
        await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [serverId, alloc.id]);

        const eggVars = await db.query<any>('SELECT * FROM egg_variables WHERE egg_id = ?', [egg.id]);
        for (const ev of eggVars) {
            let val = ev.default_value;
            if (ev.env_variable === 'SERVER_JARFILE' && raw?.jarFile) {
                val = path.basename(String(raw.jarFile));
            }
            await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
                serverId,
                ev.id,
                val,
            ]);
        }

        // If a local server lives in a legacy sibling folder (e.g. storage/node-servers or volumes), inform admin (never move blindly!)
        imported.push({ id: serverId, uuid, name: srvName, nodeId, port: Number(alloc.port), minekubEndpoint: mkEp });
    }

    await logActivity({
        event: 'admin:servers.import-disk',
        ip: req.ip,
        actorId: req.user!.id,
        properties: { importedCount: imported.length, skippedCount: skipped.length },
    });

    res.json({ ok: true, imported, skipped });
});

// Repair any DB server row pointing to a missing node/egg/owner so it re-appears safely
router.post('/servers/repair-links', async (req: Request, res: Response) => {
    const fallbackNodeId = Number(req.body?.node_id || 1);
    const fallbackOwnerId = Number(req.body?.owner_id || req.user!.id);
    const fallbackEgg = await db.queryOne<any>('SELECT id, nest_id FROM eggs ORDER BY id ASC LIMIT 1');
    const [nodes, eggs, users, allServers] = await Promise.all([
        db.query<{ id: number }>('SELECT id FROM nodes'),
        db.query<{ id: number }>('SELECT id FROM eggs'),
        db.query<{ id: number }>('SELECT id FROM users'),
        db.query<any>('SELECT id, node_id, egg_id, owner_id FROM servers'),
    ]);
    const nodeSet = new Set(nodes.map((r) => Number(r.id)));
    const eggSet = new Set(eggs.map((r) => Number(r.id)));
    const userSet = new Set(users.map((r) => Number(r.id)));
    let repaired = 0;
    for (const s of allServers) {
        const nextNode = nodeSet.has(Number(s.node_id)) ? Number(s.node_id) : fallbackNodeId;
        const nextEgg = eggSet.has(Number(s.egg_id)) ? Number(s.egg_id) : Number(fallbackEgg?.id || 1);
        const nextOwner = userSet.has(Number(s.owner_id)) ? Number(s.owner_id) : fallbackOwnerId;
        if (nextNode !== Number(s.node_id) || nextEgg !== Number(s.egg_id) || nextOwner !== Number(s.owner_id)) {
            await db.execute('UPDATE servers SET node_id = ?, egg_id = ?, owner_id = ? WHERE id = ?', [
                nextNode,
                nextEgg,
                nextOwner,
                s.id,
            ]);
            repaired++;
        }
    }
    res.json({ ok: true, repaired });
});

router.post('/servers', async (req: Request, res: Response) => {
    const {
        name,
        owner_id,
        node_id,
        allocation_id,
        egg_id,
        memory,
        swap,
        disk,
        io,
        cpu,
        database_limit,
        allocation_limit,
        backup_limit,
        image,
        startup,
        skip_scripts,
        start_on_completion,
        minecraft_version: rawMinecraftVersion,
        mc_version: rawMcVersion,
        subdomain: rawSubdomain,
        description,
    } = req.body || {};
    const minecraft_version = String(rawMinecraftVersion || rawMcVersion || 'latest').trim() || 'latest';

    if (!name || !owner_id || !egg_id) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Server name, owner, and software egg are required.'));
        return;
    }

    const targetNodeId = Number(node_id || 1);
    let alloc: any = null;
    if (allocation_id) {
        alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ? AND server_id IS NULL', [
            Number(allocation_id),
        ]);
    } else {
        alloc = await db.queryOne<any>(
            'SELECT * FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port ASC LIMIT 1',
            [targetNodeId]
        );
    }

    if (!alloc) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'No free allocation available on selected node. Add allocations in Nodes tab first.'));
        return;
    }

    const egg = await db.queryOne<any>('SELECT * FROM eggs WHERE id = ?', [Number(egg_id)]);
    if (!egg) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Software egg not found.'));
        return;
    }

    // Strict uniqueness enforcement for server name AND auto-generated/custom subdomain
    const identityCheck = await checkServerIdentityAvailable({
        name: String(name || '').trim(),
        subdomain: rawSubdomain !== undefined && String(rawSubdomain).trim() !== '' ? String(rawSubdomain) : undefined,
        reqHost: getRequestHost(req),
    });
    if (!identityCheck.ok) {
        res.status(409).json({
            ...formatApiError(
                409,
                'ServerIdentityConflictException',
                identityCheck.message || 'Server name or subdomain is already taken. Please choose a different name.'
            ),
            conflictField: identityCheck.conflictField || 'subdomain',
            suggestion: identityCheck.suggestion || null,
            label: identityCheck.label,
            baseDomain: identityCheck.baseDomain,
        });
        return;
    }

    const uuid = crypto.randomUUID();
    const uuidShort = uuid.split('-')[0];
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [alloc.node_id]);
    const skipScripts = skip_scripts ? 1 : 0;

    const resIns = await db.execute(
        `INSERT INTO servers (
            uuid, uuidShort, node_id, name, subdomain, description, status, skip_scripts, owner_id,
            memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id,
            startup, image, allocation_limit, database_limit, backup_limit, installed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
            uuid,
            uuidShort,
            alloc.node_id,
            String(name).trim(),
            identityCheck.label,
            String(description || '').trim(),
            skipScripts || isRemoteNode(node) ? null : 'installing',
            skipScripts,
            Number(owner_id),
            Math.max(0, Number(memory ?? 2048)),
            Math.max(0, Number(swap ?? 0)),
            Math.max(0, Number(disk ?? 10240)),
            Math.max(10, Math.min(1000, Number(io ?? 500))),
            Math.max(0, Number(cpu ?? 0)),
            alloc.id,
            egg.nest_id,
            egg.id,
            String(startup || egg.startup),
            String(image || 'java:auto'),
            Math.max(0, Number(allocation_limit ?? 2)),
            Math.max(0, Number(database_limit ?? 0)),
            Math.max(0, Number(backup_limit ?? 5)),
        ]
    );
    const serverId = resIns.insertId;
    const claim = await db.execute('UPDATE allocations SET server_id = ? WHERE id = ? AND server_id IS NULL', [
        serverId,
        alloc.id,
    ]);
    if (claim.affectedRows === 0) {
        await db.execute('DELETE FROM servers WHERE id = ?', [serverId]);
        res.status(409).json(
            formatApiError(409, 'AllocationConflictException', 'Selected port allocation was just claimed by another server. Please retry.')
        );
        return;
    }

    const eggVars = await db.query<any>('SELECT * FROM egg_variables WHERE egg_id = ?', [egg.id]);
    for (const ev of eggVars) {
        let val = ev.default_value;
        if (ev.env_variable === 'MINECRAFT_VERSION' && minecraft_version) {
            val = String(minecraft_version).trim();
        }
        await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
            serverId,
            ev.id,
            val,
        ]);
    }

    if (isRemoteNode(node)) {
        if (!skipScripts) {
            callRemoteNode(node, 'POST', `/agent/servers/${uuid}/software`, {
                software: egg.software_type || 'paper',
                mcVersion: minecraft_version || 'latest',
                jarFile: 'server.jar',
                port: alloc.port,
                name: String(name).trim(),
            })
                .then(async () => {
                    if (start_on_completion) {
                        await callRemoteNode(node, 'POST', `/agent/servers/${uuid}/power`, {
                            action: 'start',
                            serverMeta: {
                                software: egg.software_type || 'paper',
                                mcVersion: minecraft_version || 'latest',
                                jarFile: 'server.jar',
                                port: alloc.port,
                                name: String(name).trim(),
                                memory: Math.max(0, Number(memory ?? 2048)),
                                startup: String(startup || egg.startup),
                            },
                        }).catch(() => {});
                    }
                })
                .catch(() => {});
        }
    } else {
        fs.mkdirSync(path.join(config.paths.serversDir, uuid), { recursive: true });
        if (!skipScripts) {
            processManager
                .installServer(serverId)
                .then(async () => {
                    if (start_on_completion) {
                        await processManager.startServer(serverId).catch(() => {});
                    }
                })
                .catch(() => {});
        }
    }

    invalidateMcRouterCache();
    void syncCloudflareSrvRecord({
        serverId,
        label: identityCheck.label,
        port: Number(alloc.port || 25565),
    }).catch(() => {});

    res.status(201).json({
        ok: true,
        id: serverId,
        uuid,
        subdomain: identityCheck.label,
        subdomain_fqdn: identityCheck.fqdn,
    });
});

router.post('/servers/:id/suspend', async (req: Request, res: Response) => {
    const server = await db.queryOne<any>('SELECT * FROM servers WHERE id = ?', [req.params.id]);
    if (!server) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Server not found.'));
        return;
    }
    if (server.status === 'suspended') {
        await db.execute('UPDATE servers SET status = NULL WHERE id = ?', [server.id]);
        res.json({ ok: true, suspended: false });
    } else {
        const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [server.node_id]);
        if (isRemoteNode(node)) {
            await callRemoteNode(node, 'POST', `/agent/servers/${server.uuid}/power`, { action: 'kill' }).catch(() => {});
        } else {
            await processManager.stopServer(server.id, true);
        }
        await db.execute("UPDATE servers SET status = 'suspended', was_running = 0 WHERE id = ?", [server.id]);
        res.json({ ok: true, suspended: true });
    }
});

// Trigger manual boot-recovery check across Local Node and all online Remote Nodes
router.post('/servers/boot-recovery/run', async (req: Request, res: Response) => {
    const result = await runAllNodesBootRecovery();
    await logActivity({
        event: 'admin:servers.boot_recovery_run',
        actorId: req.user!.id,
        ip: req.ip,
        properties: { startedCount: result.started.length, skipped: result.skipped, started: result.started },
    });
    res.json({ ok: true, ...result });
});

router.delete('/servers/:id', async (req: Request, res: Response) => {
    const server = await db.queryOne<any>('SELECT * FROM servers WHERE id = ?', [req.params.id]);
    if (!server) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Server not found.'));
        return;
    }
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [server.node_id]);
    if (isRemoteNode(node)) {
        await callRemoteNode(node, 'DELETE', `/agent/servers/${server.uuid}`).catch(async () => {
            await callRemoteNode(node, 'POST', `/agent/servers/${server.uuid}/power`, { action: 'kill' }).catch(() => {});
        });
    } else {
        await processManager.stopServer(server.id, true);
    }
    await db.execute('UPDATE allocations SET server_id = NULL WHERE server_id = ?', [server.id]);
    await db.execute('DELETE FROM servers WHERE id = ?', [server.id]);
    invalidateMcRouterCache();
    if (server.cf_dns_record_id) {
        void deleteCloudflareSrvRecord(server.cf_dns_record_id).catch(() => {});
    }
    await Promise.allSettled([
        fs.promises.rm(path.join(config.paths.serversDir, server.uuid), { recursive: true, force: true }),
        fs.promises.rm(path.join(config.paths.backupsDir, server.uuid), { recursive: true, force: true }),
    ]);
    res.json({ ok: true });
});

// =========================================================================
// SUPER-ADMIN ONLY: PLAY DOMAINS MANAGER (Add -> DNS Verify -> 1-Click Switch)
// =========================================================================

router.get('/domains', async (req: Request, res: Response) => {
    const superAdmin = isSuperAdminUser(req.user);
    const data = await listPlayDomains(getRequestHost(req), superAdmin);
    res.json({ ...data, isSuperAdmin: superAdmin });
});

router.post('/domains', requireSuperAdmin, async (req: Request, res: Response) => {
    const out = await addPlayDomain({
        domain: String(req.body?.domain || ''),
        label: req.body?.label !== undefined ? String(req.body.label) : undefined,
        targetHost: req.body?.targetHost !== undefined ? String(req.body.targetHost) : undefined,
        userId: req.user?.id,
        reqHost: getRequestHost(req),
    });
    if ('error' in out) {
        res.status(out.status).json(formatApiError(out.status, 'PlayDomainException', out.error));
        return;
    }
    invalidateMcRouterCache();
    await logActivity({
        event: 'admin:domain.add',
        ip: req.ip,
        actorId: req.user!.id,
        properties: { domain: out.domain.domain, target_host: out.domain.target_host },
    });
    res.status(201).json({ ok: true, domain: out.domain });
});

router.patch('/domains/:id', requireSuperAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'Invalid domain ID.'));
        return;
    }
    const out = await updatePlayDomain(id, {
        ...(req.body?.label !== undefined ? { label: String(req.body.label) } : {}),
        ...(req.body?.targetHost !== undefined ? { targetHost: String(req.body.targetHost) } : {}),
    });
    if ('error' in out) {
        res.status(out.status).json(formatApiError(out.status, 'PlayDomainException', out.error));
        return;
    }
    invalidateMcRouterCache();
    botManager.invalidateAllBotCaches();
    await logActivity({
        event: 'admin:domain.update',
        ip: req.ip,
        actorId: req.user!.id,
        properties: {
            domain: out.domain.domain,
            target_host: out.domain.target_host,
            synced_custom_domains: out.syncedCustomDomains,
        },
    });
    res.json({ ok: true, domain: out.domain, syncedCustomDomains: out.syncedCustomDomains });
});

router.post('/domains/:id/verify', requireSuperAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'Invalid domain ID.'));
        return;
    }
    const out = await verifyPlayDomainDns(id);
    if ('error' in out) {
        res.status(out.status).json(formatApiError(out.status, 'PlayDomainException', out.error));
        return;
    }
    res.json({ ok: true, ...out.result });
});

router.post('/domains/:id/activate', requireSuperAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'Invalid domain ID.'));
        return;
    }
    const out = await activatePlayDomain(id);
    if ('error' in out) {
        res.status(out.status).json(formatApiError(out.status, 'PlayDomainException', out.error));
        return;
    }
    invalidateMcRouterCache();
    botManager.invalidateAllBotCaches();
    await logActivity({
        event: 'admin:domain.activate',
        ip: req.ip,
        actorId: req.user!.id,
        properties: {
            previous_domain: out.previousDomain,
            active_domain: out.domain.domain,
            target_host: out.domain.target_host,
            updated_custom_domains: out.updatedCustomDomains,
            total_servers: out.totalServers,
        },
    });
    res.json({
        ok: true,
        domain: out.domain,
        previousDomain: out.previousDomain,
        totalServers: out.totalServers,
        updatedCustomDomains: out.updatedCustomDomains,
        affectedServers: out.affectedServers,
    });
});

router.delete('/domains/:id', requireSuperAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json(formatApiError(400, 'ValidationException', 'Invalid domain ID.'));
        return;
    }
    const out = await deletePlayDomain(id);
    if ('error' in out) {
        res.status(out.status).json(formatApiError(out.status, 'PlayDomainException', out.error));
        return;
    }
    invalidateMcRouterCache();
    await logActivity({
        event: 'admin:domain.delete',
        ip: req.ip,
        actorId: req.user!.id,
        properties: { domain_id: id },
    });
    res.json({ ok: true });
});

router.get('/settings', async (req: Request, res: Response) => {
    const superAdmin = isSuperAdminUser(req.user);
    await ensureInitialPlayDomain(getRequestHost(req));
    const [rows, routing, bootRecovery] = await Promise.all([
        db.query<{ key: string; value: string }>('SELECT `key`, value FROM settings'),
        getRoutingSettings(true, getRequestHost(req)),
        getBootRecoverySummary(),
    ]);
    const settings: Record<string, string> = {};
    for (const r of rows) {
        // Never leak encrypted Cloudflare API token back to the browser
        if (r.key === 'settings:network:cf_api_token') continue;
        settings[r.key] = r.value;
    }
    let watchdogStatus: Record<string, unknown> | null = null;
    try {
        const wsPath = path.resolve(process.cwd(), 'storage', 'watchdog-status.json');
        if (fs.existsSync(wsPath)) {
            const parsed = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                watchdogStatus = parsed as Record<string, unknown>;
            }
        }
    } catch {
        watchdogStatus = null;
    }
    res.json({
        settings,
        isSuperAdmin: superAdmin,
        bootRecovery,
        watchdogStatus,
        routing: {
            baseDomain: routing.baseDomain,
            targetRaw: routing.targetRaw,
            targetHost: routing.targetHost,
            targetPort: routing.targetPort,
            routerEnabled: routing.routerEnabled,
            routerPort: routing.routerPort,
            routerAutoBore: routing.routerAutoBore,
            autoSubdomain: routing.autoSubdomain,
            cfZoneId: superAdmin ? routing.cfZoneId : '',
            hasCfToken: routing.hasCfToken,
        },
        routerStatus: getMcRouterStatus(),
    });
});

router.put('/settings', async (req: Request, res: Response) => {
    const cleanName = String(req.body?.appName || config.appName).trim().slice(0, 80) || config.appName;
    const updates: Record<string, string> = {
        'settings:app:name': cleanName,
        ...(req.body?.appLogo !== undefined ? { 'settings:app:logo': String(req.body.appLogo || '').trim().slice(0, 500) } : {}),
        ...(req.body?.appTagline !== undefined ? { 'settings:app:tagline': String(req.body.appTagline || '').trim().slice(0, 120) } : {}),
        ...(req.body?.consolePrefix !== undefined
            ? {
                  'settings:app:console_prefix': String(req.body.consolePrefix || '')
                      .trim()
                      .toLowerCase()
                      .replace(/[^a-z0-9-]+/g, '-')
                      .replace(/^-+|-+$/g, '')
                      .slice(0, 32),
              }
            : {}),
        ...(req.body?.supportUrl !== undefined ? { 'settings:app:support_url': String(req.body.supportUrl || '').trim().slice(0, 300) } : {}),
        ...(req.body?.botPanelUrl !== undefined ? { 'settings:bot:panel_url': String(req.body.botPanelUrl || '').trim().slice(0, 300) } : {}),
        ...(req.body?.botPanelMessage !== undefined ? { 'settings:bot:panel_message': String(req.body.botPanelMessage || '').trim().slice(0, 1000) } : {}),
        ...(req.body?.defaultTheme !== undefined ? { 'settings:app:default_theme': String(req.body.defaultTheme || 'aurora-borealis').trim().slice(0, 48) } : {}),
        ...(req.body?.registrationEnabled !== undefined
            ? { 'settings:auth:registration_enabled': req.body.registrationEnabled ? 'true' : 'false' }
            : {}),
        ...(req.body?.approvalRequired !== undefined
            ? { 'settings:auth:approval_required': req.body.approvalRequired ? 'true' : 'false' }
            : {}),
        ...(req.body?.autoRestartServers !== undefined
            ? { 'settings:panel:auto_restart_servers': req.body.autoRestartServers ? 'true' : 'false' }
            : {}),
        ...(req.body?.autoRestartDelaySec !== undefined
            ? { 'settings:panel:auto_restart_delay_sec': String(clampDelaySeconds(req.body.autoRestartDelaySec)) }
            : {}),
        ...(req.body?.autoRecoverOnConnect !== undefined
            ? { 'settings:panel:auto_recover_on_connect': req.body.autoRecoverOnConnect ? 'true' : 'false' }
            : {}),
    };
    for (const [k, v] of Object.entries(updates)) {
        const exists = await db.queryOne('SELECT id FROM settings WHERE `key` = ?', [k]);
        if (exists) {
            await db.execute('UPDATE settings SET value = ? WHERE `key` = ?', [v, k]);
        } else {
            await db.execute('INSERT INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
        }
    }

    // Subdomain, Active Play Domain & Minecraft Hostname Router settings — STRICTLY SUPER ADMIN ONLY!
    const currentRouting = await getRoutingSettings(true, getRequestHost(req));
    const superAdmin = isSuperAdminUser(req.user);
    const hasRoutingMutationAttempt =
        (req.body?.playBaseDomain !== undefined &&
            String(req.body.playBaseDomain || '')
                .trim()
                .toLowerCase()
                .replace(/^https?:\/\//i, '')
                .replace(/\/.*$/, '')
                .replace(/^\.+|\.+$/g, '') !== (currentRouting.baseDomain || '')) ||
        (req.body?.playTargetHost !== undefined &&
            parseHostAndPort(String(req.body.playTargetHost || '')).raw !== (currentRouting.targetRaw || '')) ||
        (req.body?.mcRouterEnabled !== undefined && Boolean(req.body.mcRouterEnabled) !== currentRouting.routerEnabled) ||
        (req.body?.mcRouterPort !== undefined && (Math.floor(Number(req.body.mcRouterPort) || 25565) !== currentRouting.routerPort)) ||
        (req.body?.mcRouterAutoBore !== undefined && Boolean(req.body.mcRouterAutoBore) !== currentRouting.routerAutoBore) ||
        (req.body?.autoSubdomain !== undefined && Boolean(req.body.autoSubdomain) !== currentRouting.autoSubdomain) ||
        (req.body?.cfZoneId !== undefined && String(req.body.cfZoneId || '').trim() !== (currentRouting.cfZoneId || '')) ||
        Boolean(req.body?.clearCfToken) ||
        (typeof req.body?.cfApiToken === 'string' && req.body.cfApiToken.trim().length > 0);

    if (hasRoutingMutationAttempt && !superAdmin) {
        res.status(403).json(
            formatApiError(
                403,
                'SuperAdminRequiredException',
                'Only the Protected Super Admin can modify Play Domains, VPS Target IP, or Minecraft Hostname Router settings.'
            )
        );
        return;
    }

    let touchedRouting = false;
    let domainOrTargetChanged = false;
    let nextBaseDomain = currentRouting.baseDomain;
    let nextTargetHost = currentRouting.targetHost;
    if (superAdmin) {
        if (req.body?.playBaseDomain !== undefined) {
            const cleaned = String(req.body.playBaseDomain || '')
                .trim()
                .toLowerCase()
                .replace(/^https?:\/\//i, '')
                .replace(/\/.*$/, '')
                .replace(/^\.+|\.+$/g, '')
                .slice(0, 180);
            await saveRoutingSetting('settings:network:base_domain', cleaned);
            if (cleaned !== currentRouting.baseDomain) domainOrTargetChanged = true;
            nextBaseDomain = cleaned;
            touchedRouting = true;
        }
        if (req.body?.playTargetHost !== undefined) {
            const parsedTarget = parseHostAndPort(String(req.body.playTargetHost || ''));
            const cleaned = parsedTarget.raw.slice(0, 180);
            await saveRoutingSetting('settings:network:target_host', cleaned);
            if (cleaned !== currentRouting.targetRaw) domainOrTargetChanged = true;
            nextTargetHost = cleaned;
            touchedRouting = true;
        }
        if (req.body?.mcRouterEnabled !== undefined) {
            await saveRoutingSetting('settings:network:router_enabled', req.body.mcRouterEnabled ? 'true' : 'false');
            touchedRouting = true;
        }
        if (req.body?.mcRouterPort !== undefined) {
            const p = Math.floor(Number(req.body.mcRouterPort) || 25565);
            const clamped = p >= 1024 && p <= 65535 ? p : 25565;
            await saveRoutingSetting('settings:network:router_port', String(clamped));
            touchedRouting = true;
        }
        if (req.body?.mcRouterAutoBore !== undefined) {
            await saveRoutingSetting('settings:network:router_auto_bore', req.body.mcRouterAutoBore ? 'true' : 'false');
            touchedRouting = true;
        }
        if (req.body?.autoSubdomain !== undefined) {
            await saveRoutingSetting('settings:network:auto_subdomain', req.body.autoSubdomain ? 'true' : 'false');
            touchedRouting = true;
        }
        if (req.body?.cfZoneId !== undefined) {
            await saveRoutingSetting('settings:network:cf_zone_id', String(req.body.cfZoneId || '').trim().slice(0, 80));
            touchedRouting = true;
        }
        if (req.body?.clearCfToken) {
            await saveRoutingSetting('settings:network:cf_api_token', '');
            touchedRouting = true;
        } else if (typeof req.body?.cfApiToken === 'string' && req.body.cfApiToken.trim().length > 0) {
            await saveRoutingSetting('settings:network:cf_api_token', req.body.cfApiToken.trim().slice(0, 200), true);
            touchedRouting = true;
        }
    }

    invalidateSiteSettingsCache();
    invalidateBrandCache();
    invalidateRoutingSettingsCache();
    invalidateMcRouterCache();
    botManager.invalidateAllBotCaches();
    let updatedCustomDomains = 0;
    if (domainOrTargetChanged && nextBaseDomain) {
        // Keep active play_domains row target in sync & auto-update every user custom domain target!
        await db
            .execute('UPDATE play_domains SET target_host = ? WHERE is_active = 1', [nextTargetHost || ''])
            .catch(() => {});
        const syncRes = await syncAllCustomDomainTargets(nextBaseDomain, nextTargetHost);
        updatedCustomDomains = syncRes.updatedCustomDomains;
    }
    if (touchedRouting) {
        await syncMcRouterFromSettings();
    }
    let routing = await getRoutingSettings(true, getRequestHost(req));
    const routerStatus = getMcRouterStatus();
    let dnsSync = null;
    if (touchedRouting && superAdmin && routing.cfApiToken && (routing.targetHost || routerStatus.relayActive)) {
        dnsSync = await syncAllServerCloudflareDns().catch(() => null);
        // Re-read in case Zone ID was auto-detected and saved
        routing = await getRoutingSettings(true, getRequestHost(req));
    }
    res.json({
        ok: true,
        appName: cleanName,
        updatedCustomDomains,
        dnsSync,
        routing: {
            baseDomain: routing.baseDomain,
            targetRaw: routing.targetRaw,
            targetHost: routing.targetHost,
            targetPort: routing.targetPort,
            routerEnabled: routing.routerEnabled,
            routerPort: routing.routerPort,
            routerAutoBore: routing.routerAutoBore,
            autoSubdomain: routing.autoSubdomain,
            cfZoneId: superAdmin ? routing.cfZoneId : '',
            hasCfToken: routing.hasCfToken,
        },
        routerStatus,
    });
});

router.post('/network/sync-dns', async (req: Request, res: Response) => {
    const superAdmin = isSuperAdminUser(req.user);
    if (!superAdmin) {
        res.status(403).json(
            formatApiError(403, 'SuperAdminRequiredException', 'Only the Protected Super Admin can sync Cloudflare DNS records.')
        );
        return;
    }
    const result = await syncAllServerCloudflareDns();
    const routing = await getRoutingSettings(true, getRequestHost(req));
    res.status(result.ok ? 200 : 400).json({
        ...result,
        cfZoneId: routing.cfZoneId,
        routerStatus: getMcRouterStatus(),
    });
});

router.delete('/allocations/:id', async (req: Request, res: Response) => {
    await db.execute('DELETE FROM allocations WHERE id = ? AND server_id IS NULL', [req.params.id]);
    res.json({ ok: true });
});

router.get('/locations', async (_req: Request, res: Response) => {
    const locations = await db.query<any>(
        `SELECT l.*, (SELECT COUNT(*) FROM nodes n WHERE n.location_id = l.id) AS nodes_count
         FROM locations l ORDER BY l.id ASC`
    );
    res.json({ locations });
});

router.post('/locations', async (req: Request, res: Response) => {
    const short = String(req.body?.short || '').trim();
    const long = String(req.body?.long || '').trim();
    if (!short || !long) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Short code and description are required.'));
        return;
    }
    await db.execute('INSERT INTO locations (short, `long`) VALUES (?, ?)', [short, long]);
    res.status(201).json({ ok: true });
});

router.get('/nests', async (_req: Request, res: Response) => {
    const eggs = await db.query<any>(
        'SELECT e.*, n.name AS nest_name FROM eggs e JOIN nests n ON n.id = e.nest_id ORDER BY n.id ASC, e.id ASC'
    );
    res.json({ eggs });
});

router.get('/api-keys', async (_req: Request, res: Response) => {
    const keys = await db.query<any>('SELECT id, identifier, memo, created_at FROM api_keys WHERE key_type = 2 ORDER BY id DESC');
    res.json({ keys });
});

router.post('/api-keys', async (req: Request, res: Response) => {
    const memo = String(req.body?.memo || 'Astro Cloud Admin Key').trim();
    const identifier = crypto.randomBytes(8).toString('hex');
    const secret = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(secret).digest('hex');
    await db.execute(
        `INSERT INTO api_keys (
            user_id, key_type, identifier, token, memo,
            r_servers, r_nodes, r_allocations, r_users, r_locations, r_nests, r_eggs, r_database_hosts, r_server_databases
        ) VALUES (?, 2, ?, ?, ?, 2, 2, 2, 2, 2, 2, 2, 2, 2)`,
        [req.user!.id, identifier, tokenHash, memo]
    );
    res.status(201).json({ ok: true, token: `ptla_${identifier}${secret}` });
});

router.delete('/api-keys/:id', async (req: Request, res: Response) => {
    if (isSuperAdminUser(req.user)) {
        await db.execute('DELETE FROM api_keys WHERE id = ? AND key_type = 2', [req.params.id]);
    } else {
        await db.execute('DELETE FROM api_keys WHERE id = ? AND key_type = 2 AND user_id = ?', [req.params.id, req.user!.id]);
    }
    res.json({ ok: true });
});

// =========================================================================
// Bot Connect (Host up to 10 Discord Deployer/Management Bots)
// =========================================================================

router.get('/bots', async (_req: Request, res: Response) => {
    const rows = await db.query<any>(
        'SELECT id, name, brand_name, panel_url, embed_color, embed_footer, guild_id, prefix, permissions, primary_admin_id, admin_ids, custom_commands, status, created_at FROM discord_bots ORDER BY id DESC'
    );
    const bots = rows.map((r) => {
        let perms: string[] = [];
        let admins: string[] = [];
        let customCmds: Record<string, string> = {};
        try { perms = JSON.parse(r.permissions || '[]'); } catch {}
        try { admins = JSON.parse(r.admin_ids || '[]'); } catch {}
        try { customCmds = JSON.parse(r.custom_commands || '{}'); } catch {}
        const live = botManager.getLiveStatus(r.id);
        return {
            ...r,
            permissions: perms,
            admin_ids: admins,
            custom_commands: customCmds,
            liveStatus: live.status,
            botUsername: live.username,
            lastError: live.lastError,
        };
    });
    res.json({ bots, maxBots: 10 });
});

router.post('/bots', requireSuperAdmin, async (req: Request, res: Response) => {
    const cnt = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM discord_bots');
    if (Number(cnt?.cnt || 0) >= 10) {
        res.status(400).json(formatApiError(400, 'LimitExceeded', 'Maximum 10 Discord bots allowed per panel.'));
        return;
    }
    const { name, token, brand_name, panel_url, embed_color, embed_footer, guild_id, prefix, permissions, primary_admin_id, custom_commands } = req.body || {};
    if (!name || !token) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Bot name and Discord Bot Token are required.'));
        return;
    }
    const cleanPrimary = primary_admin_id ? String(primary_admin_id).trim() : '';
    if (cleanPrimary && !/^\d{15,25}$/.test(cleanPrimary)) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Primary Admin Discord ID must be a valid numeric snowflake ID.'));
        return;
    }
    const cleanColor = embed_color && /^#?[0-9a-fA-F]{6}$/.test(String(embed_color).trim())
        ? `#${String(embed_color).trim().replace(/^#/, '').toLowerCase()}`
        : null;
    const permsJson = JSON.stringify(Array.isArray(permissions) ? permissions : ['list_servers', 'server_info', 'power', 'create_server']);
    const cmdsJson = JSON.stringify(custom_commands && typeof custom_commands === 'object' ? custom_commands : {});
    const encryptedToken = encryptSecret(String(token).trim());
    const ins = await db.execute(
        'INSERT INTO discord_bots (name, brand_name, panel_url, embed_color, embed_footer, token, guild_id, prefix, permissions, primary_admin_id, admin_ids, custom_commands, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
            String(name).trim().slice(0, 80),
            brand_name ? String(brand_name).trim().slice(0, 80) : null,
            panel_url ? String(panel_url).trim().slice(0, 255) : null,
            cleanColor,
            embed_footer ? String(embed_footer).trim().slice(0, 160) : null,
            encryptedToken,
            guild_id ? String(guild_id).trim() : null,
            String(prefix || '!').trim().slice(0, 8),
            permsJson,
            cleanPrimary || null,
            '[]',
            cmdsJson,
            'offline',
            req.user!.id,
        ]
    );
    void botManager.startBot(ins.insertId).catch(() => {});
    res.status(201).json({ ok: true, id: ins.insertId });
});

router.put('/bots/:id/config', requireSuperAdmin, async (req: Request, res: Response) => {
    const existing = await db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [req.params.id]);
    if (!existing) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Bot not found.'));
        return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 80) || existing.name : existing.name;
    const brandName = req.body?.brand_name !== undefined ? (String(req.body.brand_name).trim().slice(0, 80) || null) : existing.brand_name;
    const panelUrl = req.body?.panel_url !== undefined ? (String(req.body.panel_url).trim().slice(0, 255) || null) : existing.panel_url;
    const rawColor = req.body?.embed_color !== undefined ? String(req.body.embed_color).trim() : undefined;
    const embedColor =
        rawColor === undefined
            ? existing.embed_color
            : rawColor === ''
            ? null
            : /^#?[0-9a-fA-F]{6}$/.test(rawColor)
            ? `#${rawColor.replace(/^#/, '').toLowerCase()}`
            : existing.embed_color;
    const embedFooter = req.body?.embed_footer !== undefined ? (String(req.body.embed_footer).trim().slice(0, 160) || null) : existing.embed_footer;
    const guildId = req.body?.guild_id !== undefined ? (String(req.body.guild_id).trim() || null) : existing.guild_id;
    const prefix = req.body?.prefix ? String(req.body.prefix).trim().slice(0, 8) : existing.prefix;
    const cmds = req.body?.custom_commands !== undefined ? JSON.stringify(req.body.custom_commands || {}) : existing.custom_commands;
    const perms = Array.isArray(req.body?.permissions) ? JSON.stringify(req.body.permissions) : existing.permissions;
    const rawPrimary = req.body?.primary_admin_id !== undefined ? String(req.body.primary_admin_id || '').trim() : '';
    if (rawPrimary && !/^\d{15,25}$/.test(rawPrimary)) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Invalid Primary Admin Discord ID.'));
        return;
    }
    const primaryAdmin = !existing.primary_admin_id && rawPrimary ? rawPrimary : existing.primary_admin_id;
    const newTokenRaw = req.body?.token ? String(req.body.token).trim() : '';
    const tokenValue = newTokenRaw ? encryptSecret(newTokenRaw) : existing.token;

    await db.execute(
        'UPDATE discord_bots SET name = ?, brand_name = ?, panel_url = ?, embed_color = ?, embed_footer = ?, guild_id = ?, prefix = ?, permissions = ?, custom_commands = ?, primary_admin_id = ?, token = ? WHERE id = ?',
        [name, brandName, panelUrl, embedColor, embedFooter, guildId, prefix, perms, cmds, primaryAdmin ?? null, tokenValue, req.params.id]
    );
    botManager.invalidateBotCache(Number(req.params.id));
    if (newTokenRaw && botManager.getLiveStatus(Number(req.params.id)).status !== 'offline') {
        void botManager.startBot(Number(req.params.id)).catch(() => {});
    }
    res.json({ ok: true });
});

router.put('/bots/:id/permissions', requireSuperAdmin, async (req: Request, res: Response) => {
    const perms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];
    await db.execute('UPDATE discord_bots SET permissions = ? WHERE id = ?', [JSON.stringify(perms), req.params.id]);
    botManager.invalidateBotCache?.(Number(req.params.id));
    res.json({ ok: true });
});

router.post('/bots/:id/start', requireSuperAdmin, async (req: Request, res: Response) => {
    await botManager.startBot(Number(req.params.id));
    res.json({ ok: true });
});

router.post('/bots/:id/stop', requireSuperAdmin, async (req: Request, res: Response) => {
    await botManager.stopBot(Number(req.params.id));
    res.json({ ok: true });
});

router.delete('/bots/:id', requireSuperAdmin, async (req: Request, res: Response) => {
    await botManager.stopBot(Number(req.params.id));
    await db.execute('DELETE FROM discord_bots WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

export default router;
