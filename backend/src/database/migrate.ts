import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/index';
import { logger } from '../utils/logger';
import { db } from './connection';

function isIgnorableSchemaDuplicateError(err: unknown): boolean {
    const anyErr = err as { code?: string; errno?: number; message?: string } | null;
    const code = String(anyErr?.code || '');
    const errno = Number(anyErr?.errno || 0);
    const msg = String(anyErr?.message || '');
    return (
        code === 'ER_DUP_FIELDNAME' ||
        code === 'ER_DUP_KEYNAME' ||
        code === 'ER_TABLE_EXISTS_ERROR' ||
        errno === 1060 ||
        errno === 1061 ||
        errno === 1050 ||
        /duplicate column name/i.test(msg) ||
        /index .* already exists/i.test(msg) ||
        /table .* already exists/i.test(msg)
    );
}

/**
 * Splits a migration SQL file on top-level semicolons so partially-applied
 * upgrades on live SQLite/MySQL databases can safely skip already-present columns/indexes.
 */
function splitSqlStatements(sql: string): string[] {
    return sql
        .split(/;\s*(?:\r?\n|$)/)
        .map((stmt) =>
            stmt
                .split(/\r?\n/)
                .filter((line) => !line.trim().startsWith('--'))
                .join('\n')
                .trim()
        )
        .filter(Boolean);
}

async function execMigrationIdempotent(sql: string, migrationName: string, driver: string): Promise<void> {
    try {
        await db.execRaw(sql);
        return;
    } catch (err) {
        if (!isIgnorableSchemaDuplicateError(err)) {
            throw err;
        }
        logger.warn('Migration encountered existing column/index; retrying statements safely', {
            migration: migrationName,
            driver,
            reason: (err as Error).message,
        });
    }

    for (const stmt of splitSqlStatements(sql)) {
        try {
            await db.execRaw(`${stmt};`);
        } catch (stmtErr) {
            if (isIgnorableSchemaDuplicateError(stmtErr)) {
                // On MySQL multi-column ALTER TABLE, split individual ADD COLUMN clauses too
                const alterMatch = stmt.match(/^(ALTER\s+TABLE\s+[`"\w]+)\s+([\s\S]+)$/i);
                if (alterMatch && alterMatch[2].includes(',')) {
                    const prefix = alterMatch[1];
                    const clauses = alterMatch[2].split(/,\s*(?=ADD\b)/i).map((c) => c.trim()).filter(Boolean);
                    for (const clause of clauses) {
                        try {
                            await db.execRaw(`${prefix} ${clause};`);
                        } catch (clauseErr) {
                            if (!isIgnorableSchemaDuplicateError(clauseErr)) throw clauseErr;
                        }
                    }
                    continue;
                }
                continue;
            }
            throw stmtErr;
        }
    }
}

export async function runMigrations(): Promise<string[]> {
    await db.init();
    const driver = db.getDriver();
    const suffix = driver === 'mysql' ? '.sql' : '.sqlite.sql';

    const files = fs
        .readdirSync(config.paths.migrationsDir)
        .filter((f) => (driver === 'mysql' ? f.endsWith('.sql') && !f.endsWith('.sqlite.sql') : f.endsWith('.sqlite.sql')))
        .sort();

    // Ensure migrations table exists before checking executed migrations
    if (driver === 'mysql') {
        await db.execRaw(`
            CREATE TABLE IF NOT EXISTS \`migrations\` (
                \`id\` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                \`migration\` VARCHAR(255) NOT NULL UNIQUE,
                \`batch\` INT UNSIGNED NOT NULL DEFAULT 1,
                \`executed_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
    } else {
        await db.execRaw(`
            CREATE TABLE IF NOT EXISTS migrations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                migration TEXT NOT NULL UNIQUE,
                batch INTEGER NOT NULL DEFAULT 1,
                executed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);
    }

    const existingRows = await db.query<{ migration: string }>('SELECT migration FROM migrations');
    const executed = new Set(existingRows.map((r) => r.migration));
    const maxBatchRow = await db.queryOne<{ max_batch: number | null }>('SELECT MAX(batch) AS max_batch FROM migrations');
    const nextBatch = (maxBatchRow?.max_batch || 0) + 1;

    const ran: string[] = [];
    for (const file of files) {
        const migrationName = file.replace(suffix, '');
        if (executed.has(migrationName)) {
            continue;
        }
        const sql = fs.readFileSync(path.join(config.paths.migrationsDir, file), 'utf8');
        logger.info('Executing database migration', { migration: migrationName, driver });
        await execMigrationIdempotent(sql, migrationName, driver);
        await db.execute('INSERT INTO migrations (migration, batch) VALUES (?, ?)', [migrationName, nextBatch]);
        ran.push(migrationName);
    }

    return ran;
}
