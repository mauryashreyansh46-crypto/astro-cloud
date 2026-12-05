/**
 * Astro Cloud v4.3.2 — PM2 24/7 Self-Healing Ecosystem Configuration
 * High `max_restarts` + exponential backoff guarantees PM2 NEVER gives up after 15 crashes!
 *
 * Usage:
 *   Panel VPS:       pm2 start ecosystem.config.cjs --only ptero-js,astro-watchdog && pm2 save --force
 *   With Tunnel:     pm2 start ecosystem.config.cjs --only ptero-js,ptero-js-cloudflared,astro-watchdog && pm2 save --force
 *   Remote Node VPS: pm2 start ecosystem.config.cjs --only astro-node,astro-watchdog && pm2 save --force
 */
module.exports = {
    apps: [
        {
            name: 'ptero-js',
            script: 'npx',
            args: 'tsx server.ts',
            cwd: __dirname,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 2000,
            max_restarts: 1000000,
            min_uptime: '5s',
            kill_timeout: 12000,
            env: {
                NODE_ENV: 'production',
            },
        },
        {
            name: 'ptero-js-cloudflared',
            script: './scripts/cf-tunnel-runner.sh',
            interpreter: 'bash',
            cwd: __dirname,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 3000,
            max_restarts: 1000000,
            min_uptime: '10s',
            kill_timeout: 8000,
        },
        {
            name: 'astro-watchdog',
            script: './scripts/watchdog-daemon.sh',
            interpreter: 'bash',
            args: 'auto',
            cwd: __dirname,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 2000,
            max_restarts: 1000000,
            min_uptime: '5s',
            kill_timeout: 5000,
        },
        {
            name: 'astro-node',
            script: 'npx',
            args: 'tsx astro-node.ts',
            cwd: __dirname,
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            exp_backoff_restart_delay: 2000,
            max_restarts: 1000000,
            min_uptime: '5s',
            kill_timeout: 15000,
            env: {
                NODE_ENV: 'production',
            },
        },
    ],
};
