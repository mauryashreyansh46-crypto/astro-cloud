/**
 * Astro Cloud v4.3.8 — PM2 24/7 Ultra-Low-RAM Self-Healing Ecosystem Configuration
 * Compatible with PM2 v4 / v5 / v6 / v7+ (zero unsupported CLI flags like --min-uptime).
 *
 * Runtime priority (for ptero-js & astro-node):
 *   1) Precompiled ESM bundle (backend/bundle/{server,astro-node}.mjs) via `node` directly:
 *      - SINGLE PID, zero `tsx` wrapper (~60 MB saved), zero `esbuild --service` (~8-10 MB saved),
 *        zero runtime TypeScript transpiler cache (~40 MB saved) => ~105-120 MB less RAM per VPS!
 *      - Set ASTRO_USE_TSX=true to force live TypeScript execution without bundling.
 *   2) Fallback: single-PID `node --require tsx/preflight.cjs --import tsx/loader.mjs <entry.ts>`
 *   3) Legacy fallback: local tsx CLI -> npx tsx
 *
 * Container cgroup awareness:
 *   Reads /sys/fs/cgroup/memory.max (v2) or memory.limit_in_bytes (v1) so 512MB-1.5GB shared
 *   containers (e.g. LXC/Docker/Railway/Alooz) automatically enable low-RAM V8, Go GC & watchdog tuning
 *   and avoid host OOM/memory-guard SIGKILL (exit code 137) restart loops!
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_DIR = __dirname;
const BUNDLED_NODE = path.join(APP_DIR, 'runtime', 'node', 'bin', 'node');
const NODE_BIN = fs.existsSync(BUNDLED_NODE) ? BUNDLED_NODE : (process.execPath || 'node');
const TSX_LOADER = path.join(APP_DIR, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const TSX_PREFLIGHT = path.join(APP_DIR, 'node_modules', 'tsx', 'dist', 'preflight.cjs');
const LOCAL_TSX_CLI = path.join(APP_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const LOCAL_TSX_BIN = path.join(APP_DIR, 'node_modules', '.bin', 'tsx');
const FORCE_TSX = String(process.env.ASTRO_USE_TSX || '').toLowerCase() === 'true';

function detectMemoryLimitMB() {
    const hostMB = Math.round(os.totalmem() / (1024 * 1024));
    const candidates = [
        '/sys/fs/cgroup/memory.max',
        '/sys/fs/cgroup/memory/memory.limit_in_bytes',
    ];
    for (const file of candidates) {
        try {
            const raw = fs.readFileSync(file, 'utf8').trim();
            if (!raw || raw === 'max') continue;
            const bytes = Number(raw);
            if (Number.isFinite(bytes) && bytes > 64 * 1024 * 1024 && bytes < os.totalmem()) {
                return Math.round(bytes / (1024 * 1024));
            }
        } catch {
            // ignore unreadable cgroup path
        }
    }
    return hostMB;
}

const MEM_LIMIT_MB = detectMemoryLimitMB();
const IS_LOW_RAM = MEM_LIMIT_MB > 0 && MEM_LIMIT_MB <= 1536;
const IS_TINY_RAM = MEM_LIMIT_MB > 0 && MEM_LIMIT_MB <= 1024;

const RUNTIME_PATHS = [
    path.join(APP_DIR, 'runtime', 'node', 'bin'),
    path.join(APP_DIR, 'runtime', 'bin'),
    path.dirname(NODE_BIN),
];
const FALLBACK_SYS_PATHS = [
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
];
const MERGED_PATH = Array.from(
    new Set([
        ...RUNTIME_PATHS,
        ...(process.env.PATH ? process.env.PATH.split(':').filter(Boolean) : []),
        ...FALLBACK_SYS_PATHS,
    ])
).join(':');
const WATCHDOG_MODE = process.env.ASTRO_WATCHDOG_MODE || 'auto';

function nodeRuntimeFlags() {
    const flags = ['--no-warnings=ExperimentalWarning'];
    const customHeap = Number(process.env.ASTRO_MAX_OLD_SPACE_MB || 0);
    if (customHeap >= 64) {
        flags.push(`--max-old-space-size=${Math.floor(customHeap)}`);
    } else if (IS_TINY_RAM) {
        flags.push('--max-old-space-size=160');
    } else if (IS_LOW_RAM) {
        flags.push('--max-old-space-size=256');
    }
    return flags;
}

function nodeApp(name, entryFile, bundleFile, killTimeout) {
    const env = {
        NODE_ENV: 'production',
        DOTENV_CONFIG_QUIET: 'true',
        NO_UPDATE_NOTIFIER: '1',
        PATH: MERGED_PATH,
    };
    if (IS_LOW_RAM) {
        env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '2';
    }

    const base = {
        name,
        cwd: APP_DIR,
        exec_mode: 'fork',
        instances: 1,
        autorestart: true,
        watch: false,
        exp_backoff_restart_delay: 2000,
        max_restarts: 1000000,
        min_uptime: 5000,
        kill_timeout: killTimeout,
        env,
    };

    const bundlePath = path.join(APP_DIR, 'backend', 'bundle', bundleFile);
    if (!FORCE_TSX && fs.existsSync(bundlePath) && fs.statSync(bundlePath).size > 1024) {
        // Ultra-low-RAM single-PID compiled ESM bundle (no tsx wrapper, no runtime esbuild daemon!)
        return {
            ...base,
            script: NODE_BIN,
            args: [...nodeRuntimeFlags(), bundlePath],
            interpreter: 'none',
        };
    }

    if (fs.existsSync(TSX_LOADER)) {
        // Single-PID direct tsx ESM loader (bypasses PM2 v7 ts-node hook & tsx CLI wrapper)
        const launchArgs = [...nodeRuntimeFlags()];
        if (fs.existsSync(TSX_PREFLIGHT)) {
            launchArgs.push('--require', TSX_PREFLIGHT);
        }
        launchArgs.push('--import', pathToFileURL(TSX_LOADER).href, path.join(APP_DIR, entryFile));
        return {
            ...base,
            script: NODE_BIN,
            args: launchArgs,
            interpreter: 'none',
        };
    }

    if (fs.existsSync(LOCAL_TSX_CLI)) {
        return {
            ...base,
            script: LOCAL_TSX_CLI,
            args: entryFile,
            interpreter: NODE_BIN,
        };
    }

    return {
        ...base,
        script: fs.existsSync(LOCAL_TSX_BIN) ? LOCAL_TSX_BIN : 'npx',
        args: fs.existsSync(LOCAL_TSX_BIN) ? entryFile : `tsx ${entryFile}`,
        interpreter: fs.existsSync(LOCAL_TSX_BIN) ? NODE_BIN : undefined,
    };
}

module.exports = {
    apps: [
        nodeApp('ptero-js', 'server.ts', 'server.mjs', 12000),
        {
            name: 'ptero-js-cloudflared',
            script: path.join(APP_DIR, 'scripts', 'cf-tunnel-runner.sh'),
            interpreter: 'bash',
            cwd: APP_DIR,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 3000,
            max_restarts: 1000000,
            min_uptime: 10000,
            kill_timeout: 8000,
            env: {
                GOGC: process.env.GOGC || (IS_LOW_RAM ? '35' : '50'),
                GOMEMLIMIT: process.env.GOMEMLIMIT || (IS_LOW_RAM ? '48MiB' : '96MiB'),
                PATH: MERGED_PATH,
            },
        },
        {
            name: 'astro-watchdog',
            script: path.join(APP_DIR, 'scripts', 'watchdog-daemon.sh'),
            interpreter: 'bash',
            args: WATCHDOG_MODE,
            cwd: APP_DIR,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 2000,
            max_restarts: 1000000,
            min_uptime: 5000,
            kill_timeout: 5000,
            env: {
                ASTRO_WATCHDOG_MODE: WATCHDOG_MODE,
                ASTRO_WATCHDOG_INTERVAL_SEC: process.env.ASTRO_WATCHDOG_INTERVAL_SEC || (IS_LOW_RAM ? '45' : '25'),
                PATH: MERGED_PATH,
            },
        },
        nodeApp('astro-node', 'astro-node.ts', 'astro-node.mjs', 15000),
    ],
};
