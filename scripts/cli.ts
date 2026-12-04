import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../backend/src/database/connection';
import { backupDatabase, restoreDatabase } from '../backend/src/database/backup';
import { runMigrations } from '../backend/src/database/migrate';
import { runSeeders } from '../backend/src/database/seed';
import { discoverJavaRuntimes, installTemurinJava } from '../backend/src/minecraft/java';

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
            default:
                console.error(
                    'Usage: tsx scripts/cli.ts <migrate|seed|db-backup|db-restore|java-check|java-install|create-admin|create-superadmin|remove-superadmin|repair-minekube>'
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
