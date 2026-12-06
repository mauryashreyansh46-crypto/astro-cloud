import fs from 'node:fs';
import path from 'node:path';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { config } from '../config/index';
import { logger } from '../utils/logger';

let mysqlModulePromise: Promise<typeof import('mysql2/promise')> | null = null;
function loadMysql(): Promise<typeof import('mysql2/promise')> {
    if (!mysqlModulePromise) {
        mysqlModulePromise = import('mysql2/promise');
    }
    return mysqlModulePromise;
}

export interface ExecResult {
    insertId: number;
    affectedRows: number;
}

export type SqlParam = string | number | boolean | null | undefined;

function normalizeParams(params: SqlParam[]): (string | number | null)[] {
    return params.map((p) => {
        if (p === undefined || p === null) return null;
        if (typeof p === 'boolean') return p ? 1 : 0;
        return p;
    });
}

const MAX_PREPARED_CACHE = 384;

class DatabaseManager {
    private driver: 'mysql' | 'sqlite' = 'mysql';
    private pool: Pool | null = null;
    private sqliteDb: DatabaseSync | null = null;
    private stmtCache = new Map<string, StatementSync>();
    private initialized = false;
    private initPromise: Promise<void> | null = null;

    async init(): Promise<void> {
        if (this.initialized) return;
        if (this.initPromise) return this.initPromise;

        this.initPromise = this.doInit().finally(() => {
            if (!this.initialized) this.initPromise = null;
        });
        return this.initPromise;
    }

    private async doInit(): Promise<void> {
        if (config.db.connection === 'mysql') {
            try {
                const mysql = await loadMysql();
                // Keep multipleStatements OFF on the general pool to prevent stacked SQL injection
                const pool = mysql.createPool({
                    host: config.db.host,
                    port: config.db.port,
                    user: config.db.username,
                    password: config.db.password,
                    database: config.db.database,
                    waitForConnections: true,
                    connectionLimit: config.db.poolLimit,
                    queueLimit: 0,
                    multipleStatements: false,
                    dateStrings: true,
                });
                await pool.query('SELECT 1');
                this.pool = pool;
                this.driver = 'mysql';
                this.initialized = true;
                logger.info('Connected to MySQL/MariaDB database pool', {
                    host: config.db.host,
                    database: config.db.database,
                });
                return;
            } catch (err) {
                if (!config.db.allowSqliteDevFallback) {
                    throw err;
                }
                logger.warn('MySQL unavailable; falling back to SQLite database (set ALLOW_SQLITE_DEV_FALLBACK=false in strict MySQL production)', {
                    sqlitePath: config.db.sqlitePath,
                    reason: (err as Error).message,
                });
            }
        }

        fs.mkdirSync(path.dirname(config.db.sqlitePath), { recursive: true });
        this.sqliteDb = new DatabaseSync(config.db.sqlitePath);
        // Enable WAL mode with lean memory limits so Panel stays tiny & snappy alongside Minecraft on small VPSes
        this.sqliteDb.exec(
            'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000; PRAGMA mmap_size = 33554432;'
        );
        try {
            this.sqliteDb.exec(`
                CREATE INDEX IF NOT EXISTS idx_egg_variables_egg ON egg_variables(egg_id);
                CREATE INDEX IF NOT EXISTS idx_subusers_server ON subusers(server_id);
                CREATE INDEX IF NOT EXISTS idx_databases_server ON databases(server_id);
                CREATE INDEX IF NOT EXISTS idx_ssh_keys_user ON user_ssh_keys(user_id);
                CREATE INDEX IF NOT EXISTS idx_allocations_node_server ON allocations(node_id, server_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
                CREATE INDEX IF NOT EXISTS idx_servers_node ON servers(node_id);
                CREATE INDEX IF NOT EXISTS idx_servers_owner ON servers(owner_id);
            `);
        } catch {
            // Schema tables may not exist yet prior to first migration
        }
        this.driver = 'sqlite';
        this.initialized = true;
        logger.info('Connected to SQLite database (WAL mode)', { path: config.db.sqlitePath });
    }

    private prepareSqlite(sql: string): StatementSync {
        const cached = this.stmtCache.get(sql);
        if (cached) return cached;
        if (this.stmtCache.size >= MAX_PREPARED_CACHE) {
            this.stmtCache.clear();
        }
        const stmt = this.sqliteDb!.prepare(sql);
        this.stmtCache.set(sql, stmt);
        return stmt;
    }

    getDriver(): 'mysql' | 'sqlite' {
        return this.driver;
    }

    async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
        await this.init();
        const bound = normalizeParams(params);
        if (this.driver === 'mysql' && this.pool) {
            const [rows] = await this.pool.execute<RowDataPacket[]>(sql, bound);
            return rows as unknown as T[];
        }
        const stmt = this.prepareSqlite(sql);
        return stmt.all(...bound) as unknown as T[];
    }

    async queryOne<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
        const rows = await this.query<T>(sql, params);
        return rows.length > 0 ? rows[0] : null;
    }

    async execute(sql: string, params: SqlParam[] = []): Promise<ExecResult> {
        await this.init();
        const bound = normalizeParams(params);
        if (this.driver === 'mysql' && this.pool) {
            const [res] = await this.pool.execute<ResultSetHeader>(sql, bound);
            return { insertId: Number(res.insertId || 0), affectedRows: Number(res.affectedRows || 0) };
        }
        const stmt = this.prepareSqlite(sql);
        const info = stmt.run(...bound);
        return {
            insertId: Number(info.lastInsertRowid || 0),
            affectedRows: Number(info.changes || 0),
        };
    }

    /**
     * Execute raw multi-statement migration SQL safely using a dedicated one-shot MySQL connection
     * so multipleStatements stays disabled on the shared query pool.
     */
    async execRaw(sql: string): Promise<void> {
        await this.init();
        if (this.driver === 'mysql') {
            const mysql = await loadMysql();
            const conn = await mysql.createConnection({
                host: config.db.host,
                port: config.db.port,
                user: config.db.username,
                password: config.db.password,
                database: config.db.database,
                multipleStatements: true,
                dateStrings: true,
            });
            try {
                await conn.query(sql);
            } finally {
                await conn.end();
            }
            return;
        }
        this.sqliteDb!.exec(sql);
    }

    async purgeExpiredSessions(): Promise<number> {
        try {
            const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
            const res = await this.execute('DELETE FROM sessions WHERE expires_at < ?', [nowIso]);
            return res.affectedRows;
        } catch {
            return 0;
        }
    }

    async close(): Promise<void> {
        this.stmtCache.clear();
        if (this.pool) {
            await this.pool.end();
            this.pool = null;
        }
        if (this.sqliteDb) {
            try {
                this.sqliteDb.exec('PRAGMA wal_checkpoint(PASSIVE);');
            } catch {
                // ignore
            }
            this.sqliteDb.close();
            this.sqliteDb = null;
        }
        this.initialized = false;
        this.initPromise = null;
    }
}

export const db = new DatabaseManager();
