/**
 * Astro Cloud v4.3.4 — PM2 24/7 Self-Healing Ecosystem Configuration
 * Compatible with PM2 v4 / v5 / v6 / v7+ (avoids unsupported CLI flags like --min-uptime / --max-restarts).
 * Automatically resolves local bundled runtime (`./runtime/node/bin/node`, `./node_modules/tsx/dist/cli.mjs`)
 * when installed without global Node.js/PM2!
 */
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = __dirname;
const BUNDLED_NODE = path.join(APP_DIR, 'runtime', 'node', 'bin', 'node');
const NODE_BIN = fs.existsSync(BUNDLED_NODE) ? BUNDLED_NODE : 'node';
const LOCAL_TSX_CLI = path.join(APP_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const LOCAL_TSX_BIN = path.join(APP_DIR, 'node_modules', '.bin', 'tsx');
const HAS_LOCAL_TSX = fs.existsSync(LOCAL_TSX_CLI);

const RUNTIME_PATHS = [
    path.join(APP_DIR, 'runtime', 'node', 'bin'),
    path.join(APP_DIR, 'runtime', 'bin'),
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
].join(':');
const MERGED_PATH = process.env.PATH ? `${RUNTIME_PATHS}:${process.env.PATH}` : RUNTIME_PATHS;
const WATCHDOG_MODE = process.env.ASTRO_WATCHDOG_MODE || 'auto';

function tsxApp(name, entryFile, killTimeout) {
    if (HAS_LOCAL_TSX) {
        return {
            name,
            script: LOCAL_TSX_CLI,
            args: entryFile,
            interpreter: NODE_BIN,
            cwd: APP_DIR,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 2000,
            max_restarts: 1000000,
            min_uptime: 5000,
            kill_timeout: killTimeout,
            env: {
                NODE_ENV: 'production',
                PATH: MERGED_PATH,
            },
        };
    }
    return {
        name,
        script: fs.existsSync(LOCAL_TSX_BIN) ? LOCAL_TSX_BIN : 'npx',
        args: fs.existsSync(LOCAL_TSX_BIN) ? entryFile : `tsx ${entryFile}`,
        interpreter: fs.existsSync(LOCAL_TSX_BIN) ? NODE_BIN : undefined,
        cwd: APP_DIR,
        exec_mode: 'fork',
        instances: 1,
        autorestart: true,
        watch: false,
        exp_backoff_restart_delay: 2000,
        max_restarts: 1000000,
        min_uptime: 5000,
        kill_timeout: killTimeout,
        env: {
            NODE_ENV: 'production',
            PATH: MERGED_PATH,
        },
    };
}

module.exports = {
    apps: [
        tsxApp('ptero-js', 'server.ts', 12000),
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
                PATH: MERGED_PATH,
            },
        },
        tsxApp('astro-node', 'astro-node.ts', 15000),
    ],
};
