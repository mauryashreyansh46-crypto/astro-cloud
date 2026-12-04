import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../backend/src/database/connection';
import { backupDatabase, restoreDatabase } from '../backend/src/database/backup';
import { runMigrations } from '../backend/src/database/migrate';
import { runSeeders } from '../backend/src/database/seed';
import { discoverJavaRuntimes, installTemurinJava } from '../backend/src/minecraft/java';
import { allocateUniqueSubdomainForRecovery } from '../backend/src/network/subdomains';

async function main() {
    const [, , cmd, ...args] = process.argv;

    try {
        switch (cmd) {
            case 'migrate': {
                const ran = await runMigrations();
                console.log('Migrations complete:', ran.length ? ran.join(', ') : 'up to date');
                break;
            }
            case 'seed': {
                await runMigrations();
                await runSeeders();
                console.log('Database seeding complete.');
                break;
            }
            case 'db-backup': {
                const dest = await backupDatabase(args[0]);
                console.log('Database backup created:', dest);
                break;
            }
            case 'db-restore': {
                if (!args[0]) throw new Error('Usage: cli.ts db-restore <backup-file>');
                await restoreDatabase(args[0]);
                console.log('Database restored from:', args[0]);
                break;
            }
            case 'java-check': {
                const runtimes = await discoverJavaRuntimes();
                console.log(JSON.stringify(runtimes, null, 2));
                break;
            }
            case 'java-install': {
                const ver = Number(args[0] || 21) as 8 | 11 | 17 | 21 | 25;
                if (![8, 11, 17, 21, 25].includes(ver)) throw new Error('Supported Java versions: 8, 11, 17, 21, 25');
                const rt = await installTemurinJava(ver, (m) => console.log(m));
                console.log('Installed:', rt);
                break;
            }
            case 'create-admin': {
                const email = args[0]?.trim();
                const username = args[1]?.trim().toLowerCase();
                const password = args[2];
                if (!email || !username || !password) {
                    throw new Error('Usage: cli.ts create-admin <email> <username> <password>');
                }
                await runMigrations();
                const hash = await bcrypt.hash(password, 10);
                const existing = await db.queryOne<{ id: number }>(
                    'SELECT id FROM users WHERE email = ? OR username = ?',
                    [email, username]
                );
                if (existing) {
                    await db.execute('UPDATE users SET password = ?, root_admin = 1 WHERE id = ?', [hash, existing.id]);
                    console.log(`Updated admin user ${username} (${email})`);
                } else {
                    await db.execute(
                        `INSERT INTO users (uuid, username, email, name_first, name_last, password, language, root_admin, gravatar)
                         VALUES (?, ?, ?, 'System', 'Administrator', ?, 'en', 1, 1)`,
                        [crypto.randomUUID(), username, email, hash]
                    );
                    console.log(`Created admin user ${username} (${email})`);
                }
                break;
            }
            case 'create-superadmin': {
                const email = args[0]?.trim();
                const username = args[1]?.trim().toLowerCase();
                const password = args[2];
                if (!email || !username || !password) {
                    throw new Error('Usage: cli.ts create-superadmin <email> <username> <password>');
                }
                await runMigrations();
                const hash = await bcrypt.hash(password, 10);
                const existing = await db.queryOne<{ id: number }>(
                    'SELECT id FROM users WHERE email = ? OR username = ?',
                    [email, username]
                );
                if (existing) {
                    await db.execute(
                        "UPDATE users SET password = ?, root_admin = 1, super_admin = 1, account_status = 'approved' WHERE id = ?",
                        [hash, existing.id]
                    );
                    console.log(`Promoted ${username} (${email}) to SUPER ADMIN!`);
                } else {
                    await db.execute(
                        `INSERT INTO users (uuid, username, email, name_first, name_last, password, language, root_admin, super_admin, account_status, gravatar)
                         VALUES (?, ?, ?, 'Super', 'Admin', ?, 'en', 1, 1, 'approved', 1)`,
                        [crypto.randomUUID(), username, email, hash]
                    );
                    console.log(`Created SUPER ADMIN ${username} (${email})!`);
                }
                break;
            }
            case 'remove-superadmin': {
                const identifier = args[0]?.trim().toLowerCase();
                if (!identifier) {
                    throw new Error('Usage: cli.ts remove-superadmin <username_or_email>');
                }
                await runMigrations();
                await db.execute('UPDATE users SET super_admin = 0 WHERE LOWER(username) = ? OR LOWER(email) = ?', [
                    identifier,
                    identifier,
                ]);
                console.log(`Removed SUPER ADMIN privilege from ${identifier}`);
                break;
            }
            case 'repair-minekube': {
                const fsMod = await import('node:fs');
                const pathMod = await import('node:path');
                const { config: cfg } = await import('../backend/src/config/index');
                const { readServerOnlineMode, syncMinekubeOfflineMode } = await import('../backend/src/minecraft/minekub');
                const dirs = [
                    cfg.paths.serversDir,
                    pathMod.resolve(process.cwd(), 'storage', 'node-servers'),
                    pathMod.resolve(process.cwd(), 'volumes'),
                ];
                let scanned = 0;
                let repaired = 0;
                for (const root of dirs) {
                    if (!fsMod.existsSync(root)) continue;
                    for (const entry of fsMod.readdirSync(root, { withFileTypes: true })) {
                        if (!entry.isDirectory()) continue;
                        const sDir = pathMod.join(root, entry.name);
                        const hasConnect =
                            fsMod.existsSync(pathMod.join(sDir, 'plugins', 'connect-spigot.jar')) ||
                            fsMod.existsSync(pathMod.join(sDir, 'plugins', 'connect', 'config.yml')) ||
                            fsMod.existsSync(pathMod.join(sDir, 'mods', 'connect-fabric.jar'));
                        if (!hasConnect) continue;
                        scanned++;
                        const onlineMode = readServerOnlineMode(sDir);
                        syncMinekubeOfflineMode(sDir, onlineMode);
                        repaired++;
                    }
                }
                console.log(`Minekube auto-repair complete: ${repaired}/${scanned} server(s) verified & synced.`);
                break;
            }
            case 'recover-servers': {
                const pathMod = await import('node:path');
                const { config: cfg } = await import('../backend/src/config/index');
                const { ensureServerDirLinked, getStandardServerScanRoots, scanRootsForDiskServers } = await import(
                    '../backend/src/minecraft/minekub'
                );
                await runMigrations();

                const flag = (key: string) => {
                    const hit = args.find((a) => a.startsWith(`--${key}=`));
                    return hit ? hit.slice(key.length + 3) : undefined;
                };
                const includeEmpty = args.includes('--include-empty');
                const nodeId = Number(flag('node') || 1);
                const customDir = flag('dir');

                const adminUser =
                    (flag('owner')
                        ? await db.queryOne<any>('SELECT id, username FROM users WHERE id = ?', [Number(flag('owner'))])
                        : null) ||
                    (await db.queryOne<any>('SELECT id, username FROM users WHERE root_admin = 1 ORDER BY id ASC LIMIT 1')) ||
                    (await db.queryOne<any>('SELECT id, username FROM users ORDER BY id ASC LIMIT 1'));
                if (!adminUser) throw new Error('No user exists in database. Create an admin first.');

                const eggs = await db.query<any>('SELECT * FROM eggs ORDER BY id ASC');
                const fallbackEgg = eggs.find((e) => String(e.software_type).toLowerCase() === 'paper') || eggs[0];
                if (!fallbackEgg) throw new Error('No software eggs found in database. Run seed first.');

                const roots = customDir ? [customDir] : getStandardServerScanRoots(cfg.paths.serversDir);
                const found = scanRootsForDiskServers(roots);
                let linked = 0;
                let skipped = 0;

                for (const item of found) {
                    if (item.isEmpty && !includeEmpty) {
                        console.log(`  [skip empty] ${item.uuid} (${item.sizeBytes} B)`);
                        skipped++;
                        continue;
                    }
                    const exists = await db.queryOne<any>('SELECT id, name FROM servers WHERE uuid = ?', [item.uuid]);
                    if (exists) {
                        console.log(`  [already linked] ${item.uuid} -> "${exists.name}" (#${exists.id})`);
                        skipped++;
                        continue;
                    }
                    if (nodeId === 1) {
                        ensureServerDirLinked(cfg.paths.serversDir, item.uuid, item.sourceRoot);
                    }
                    const egg = eggs.find((e) => String(e.software_type).toLowerCase() === item.software) || fallbackEgg;
                    let alloc =
                        (await db.queryOne<any>(
                            'SELECT * FROM allocations WHERE node_id = ? AND port = ? AND server_id IS NULL LIMIT 1',
                            [nodeId, item.port]
                        )) ||
                        (await db.queryOne<any>(
                            'SELECT * FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port ASC LIMIT 1',
                            [nodeId]
                        ));
                    if (!alloc) {
                        const used = new Set(
                            (await db.query<{ port: number }>('SELECT port FROM allocations WHERE node_id = ?', [nodeId])).map((r) => Number(r.port))
                        );
                        let p = item.port;
                        while (used.has(p) && p < 65500) p++;
                        const ia = await db.execute('INSERT INTO allocations (node_id, ip, port, notes) VALUES (?, ?, ?, ?)', [
                            nodeId,
                            '0.0.0.0',
                            p,
                            'Recovered via CLI',
                        ]);
                        alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE id = ?', [ia.insertId]);
                    }
                    let uuidShort = item.uuidShort;
                    if (await db.queryOne('SELECT id FROM servers WHERE uuidShort = ?', [uuidShort])) {
                        uuidShort = crypto.randomBytes(4).toString('hex');
                    }
                    const recoveredSub = await allocateUniqueSubdomainForRecovery(item.suggestedName, uuidShort);
                    const ins = await db.execute(
                        `INSERT INTO servers (
                            uuid, uuidShort, node_id, name, subdomain, description, status, skip_scripts, owner_id,
                            memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id,
                            startup, image, allocation_limit, database_limit, backup_limit,
                            minekub_enabled, minekub_endpoint, installed_at
                        ) VALUES (?, ?, ?, ?, ?, 'Recovered from disk (files preserved)', NULL, 1, ?, 2048, 0, 10240, 500, 0, 0, ?, ?, ?, ?, 'java:auto', 2, 0, 5, 0, NULL, CURRENT_TIMESTAMP)`,
                        [
                            item.uuid,
                            uuidShort,
                            nodeId,
                            item.suggestedName,
                            recoveredSub,
                            adminUser.id,
                            alloc.id,
                            egg.nest_id,
                            egg.id,
                            egg.startup,
                        ]
                    );
                    await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [ins.insertId, alloc.id]);
                    console.log(
                        `  [RECOVERED] ${item.uuid} -> "${item.suggestedName}" (node=${nodeId}, port=${alloc.port}, sw=${item.software}, mk=${item.minekubEndpoint || 'none'}, size=${Math.round(item.sizeBytes / 1024 / 1024)}MB)`
                    );
                    linked++;
                }
                console.log(`Recovery done: ${linked} server(s) linked, ${skipped} skipped (owner=${adminUser.username}).`);
                break;
            }
            default:
                console.error(
                    'Usage: tsx scripts/cli.ts <migrate|seed|db-backup|db-restore|java-check|java-install|create-admin|create-superadmin|remove-superadmin|repair-minekube|recover-servers>'
                );
                process.exitCode = 1;
        }
    } finally {
        await db.close();
    }
}

main().catch((err) => {
    console.error('CLI Error:', err);
    process.exit(1);
});
