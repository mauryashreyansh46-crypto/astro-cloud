import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Request, Response, Router } from 'express';
import { config } from '../config/index';
import { db } from '../database/connection';
import { hasActiveAgentTunnel } from '../nodes/nodeBridge';
import { discoverJavaRuntimes } from '../minecraft/java';
import { formatApiError, getRequestHost, isHttpsRequest, requireAdmin } from '../middleware/auth';
import { buildNodeBaseUrl, callRemoteNode, isRemoteNode } from '../nodes/nodeBridge';
import { processManager } from '../processes/ServerProcessManager';
import { logActivity } from '../services/activityService';
import { botManager } from '../services/botManager';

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
    if (!node || node.daemon_token !== tokenSecret) {
        res.status(401).json(formatApiError(401, 'Unauthorized', 'Invalid node credentials.'));
        return;
    }

    const version = String(req.body?.version || '2.0.0-astro-node').slice(0, 64);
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
    return `PANEL_URL="${panelUrl}" NODE_TOKEN_ID="${node.daemon_token_id}" NODE_TOKEN="${node.daemon_token}" NODE_PORT="${node.daemonListen}" npx tsx astro-node.ts`;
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
    const nextAdmin = u.root_admin ? 0 : 1;
    await db.execute('UPDATE users SET root_admin = ? WHERE id = ?', [nextAdmin, req.params.id]);
    res.json({ ok: true, root_admin: Boolean(nextAdmin) });
});

router.post('/users', async (req: Request, res: Response) => {
    const { username, email, name_first, name_last, password, root_admin } = req.body || {};
    if (!username || !email || !name_first || !name_last || !password || String(password).length < 8) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'All fields and min 8 char password required.'));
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
    const owned = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM servers WHERE owner_id = ?', [req.params.id]);
    if (Number(owned?.cnt || 0) > 0) {
        res.status(400).json(formatApiError(400, 'BadRequestHttpException', 'Delete or reassign user servers first.'));
        return;
    }
    await db.execute('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

// =========================================================================
// Multi-Node Management & Allocations
// =========================================================================

router.get('/nodes', async (req: Request, res: Response) => {
    const panelOrigin = buildPanelOrigin(req);
    const nodes = await db.query<any>(
        `SELECT n.*, l.short AS location_short,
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
        const hbMs = n.last_heartbeat_at ? new Date(n.last_heartbeat_at.includes('T') ? n.last_heartbeat_at : n.last_heartbeat_at.replace(' ', 'T') + 'Z').getTime() : 0;
        const online = n.id === 1 || hasActiveAgentTunnel(n.id) || (hbMs > 0 && Date.now() - hbMs < 45_000);
        return {
            ...n,
            online,
            system_info: sysInfo,
            joinCommand: n.id === 1 ? null : buildJoinCommand(panelOrigin, n),
        };
    });
    const locations = await db.query<any>('SELECT * FROM locations ORDER BY id ASC');
    res.json({ nodes: enriched, locations });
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

router.get('/servers', async (_req: Request, res: Response) => {
    const [servers, nodes, eggs, users, freeAllocations] = await Promise.all([
        db.query<any>(
            `SELECT s.*, u.username AS owner_username, e.name AS egg_name, e.software_type, n.name AS node_name, a.ip, a.port
             FROM servers s
             JOIN users u ON u.id = s.owner_id
             JOIN eggs e ON e.id = s.egg_id
             JOIN nodes n ON n.id = s.node_id
             LEFT JOIN allocations a ON a.id = s.allocation_id
             ORDER BY s.id DESC`
        ),
        db.query<any>('SELECT id, name, fqdn, node_type FROM nodes ORDER BY id ASC'),
        db.query<any>('SELECT id, name, software_type, nest_id FROM eggs ORDER BY id ASC'),
        db.query<any>("SELECT id, username, email, account_status FROM users WHERE account_status = 'approved' OR root_admin = 1 ORDER BY id ASC"),
        db.query<any>('SELECT * FROM allocations WHERE server_id IS NULL ORDER BY node_id ASC, port ASC'),
    ]);
    res.json({ servers, nodes, eggs, users, freeAllocations });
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
        minecraft_version,
        description,
    } = req.body || {};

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

    const uuid = crypto.randomUUID();
    const uuidShort = uuid.split('-')[0];
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [alloc.node_id]);
    const skipScripts = skip_scripts ? 1 : 0;

    const resIns = await db.execute(
        `INSERT INTO servers (
            uuid, uuidShort, node_id, name, description, status, skip_scripts, owner_id,
            memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id,
            startup, image, allocation_limit, database_limit, backup_limit, installed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
            uuid,
            uuidShort,
            alloc.node_id,
            String(name).trim(),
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
    await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [serverId, alloc.id]);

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
            }).catch(() => {});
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

    res.status(201).json({ ok: true, id: serverId, uuid });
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
        await db.execute("UPDATE servers SET status = 'suspended' WHERE id = ?", [server.id]);
        res.json({ ok: true, suspended: true });
    }
});

router.delete('/servers/:id', async (req: Request, res: Response) => {
    const server = await db.queryOne<any>('SELECT * FROM servers WHERE id = ?', [req.params.id]);
    if (!server) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Server not found.'));
        return;
    }
    const node = await db.queryOne<any>('SELECT * FROM nodes WHERE id = ?', [server.node_id]);
    if (isRemoteNode(node)) {
        await callRemoteNode(node, 'POST', `/agent/servers/${server.uuid}/power`, { action: 'kill' }).catch(() => {});
    } else {
        await processManager.stopServer(server.id, true);
    }
    await db.execute('UPDATE allocations SET server_id = NULL WHERE server_id = ?', [server.id]);
    await db.execute('DELETE FROM servers WHERE id = ?', [server.id]);
    fs.rmSync(path.join(config.paths.serversDir, server.uuid), { recursive: true, force: true });
    fs.rmSync(path.join(config.paths.backupsDir, server.uuid), { recursive: true, force: true });
    res.json({ ok: true });
});

router.get('/settings', async (_req: Request, res: Response) => {
    const rows = await db.query<{ key: string; value: string }>('SELECT `key`, value FROM settings');
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.key] = r.value;
    res.json({ settings });
});

router.put('/settings', async (req: Request, res: Response) => {
    const updates: Record<string, string> = {
        'settings:app:name': String(req.body?.appName || config.appName).trim(),
        ...(req.body?.appLogo !== undefined ? { 'settings:app:logo': String(req.body.appLogo || '').trim() } : {}),
    };
    for (const [k, v] of Object.entries(updates)) {
        const exists = await db.queryOne('SELECT id FROM settings WHERE `key` = ?', [k]);
        if (exists) {
            await db.execute('UPDATE settings SET value = ? WHERE `key` = ?', [v, k]);
        } else {
            await db.execute('INSERT INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
        }
    }
    res.json({ ok: true });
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
    await db.execute('DELETE FROM api_keys WHERE id = ? AND key_type = 2', [req.params.id]);
    res.json({ ok: true });
});

// =========================================================================
// Bot Connect (Host up to 10 Discord Deployer/Management Bots)
// =========================================================================

router.get('/bots', async (_req: Request, res: Response) => {
    const rows = await db.query<any>(
        'SELECT id, name, guild_id, prefix, permissions, primary_admin_id, admin_ids, custom_commands, status, created_at FROM discord_bots ORDER BY id DESC'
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

router.post('/bots', async (req: Request, res: Response) => {
    if (!req.user?.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only a Super Admin can create Discord bots.'));
        return;
    }
    const cnt = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM discord_bots');
    if (Number(cnt?.cnt || 0) >= 10) {
        res.status(400).json(formatApiError(400, 'LimitExceeded', 'Maximum 10 Discord bots allowed per panel.'));
        return;
    }
    const { name, token, guild_id, prefix, permissions, primary_admin_id, custom_commands } = req.body || {};
    if (!name || !token) {
        res.status(422).json(formatApiError(422, 'ValidationException', 'Bot name and Discord Bot Token are required.'));
        return;
    }
    const permsJson = JSON.stringify(Array.isArray(permissions) ? permissions : ['list_servers', 'server_info']);
    const cmdsJson = JSON.stringify(custom_commands && typeof custom_commands === 'object' ? custom_commands : {});
    const ins = await db.execute(
        'INSERT INTO discord_bots (name, token, guild_id, prefix, permissions, primary_admin_id, admin_ids, custom_commands, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
            String(name).trim(),
            String(token).trim(),
            guild_id ? String(guild_id).trim() : null,
            String(prefix || '!').trim(),
            permsJson,
            primary_admin_id ? String(primary_admin_id).trim() : null,
            '[]',
            cmdsJson,
            'offline',
            req.user!.id,
        ]
    );
    void botManager.startBot(ins.insertId).catch(() => {});
    res.status(201).json({ ok: true, id: ins.insertId });
});

router.put('/bots/:id/config', async (req: Request, res: Response) => {
    if (!req.user?.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only a Super Admin can edit bot configuration.'));
        return;
    }
    const existing = await db.queryOne<any>('SELECT primary_admin_id FROM discord_bots WHERE id = ?', [req.params.id]);
    if (!existing) {
        res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Bot not found.'));
        return;
    }
    const prefix = req.body?.prefix ? String(req.body.prefix).trim() : undefined;
    const cmds = req.body?.custom_commands ? JSON.stringify(req.body.custom_commands) : undefined;
    // Primary admin is locked once set
    const primaryAdmin = !existing.primary_admin_id && req.body?.primary_admin_id ? String(req.body.primary_admin_id).trim() : existing.primary_admin_id;
    await db.execute(
        'UPDATE discord_bots SET prefix = COALESCE(?, prefix), custom_commands = COALESCE(?, custom_commands), primary_admin_id = ? WHERE id = ?',
        [prefix ?? null, cmds ?? null, primaryAdmin ?? null, req.params.id]
    );
    res.json({ ok: true });
});

router.put('/bots/:id/permissions', async (req: Request, res: Response) => {
    const perms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];
    await db.execute('UPDATE discord_bots SET permissions = ? WHERE id = ?', [JSON.stringify(perms), req.params.id]);
    res.json({ ok: true });
});

router.post('/bots/:id/start', async (req: Request, res: Response) => {
    await botManager.startBot(Number(req.params.id));
    res.json({ ok: true });
});

router.post('/bots/:id/stop', async (req: Request, res: Response) => {
    await botManager.stopBot(Number(req.params.id));
    res.json({ ok: true });
});

router.delete('/bots/:id', async (req: Request, res: Response) => {
    if (!req.user?.super_admin) {
        res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Only a Super Admin can delete Discord bots.'));
        return;
    }
    await botManager.stopBot(Number(req.params.id));
    await db.execute('DELETE FROM discord_bots WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
});

export default router;
