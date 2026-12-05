/**
 * Astro Cloud v4.3 — PM2 Ecosystem Configuration
 * Usage:
 *   Panel VPS:       pm2 start ecosystem.config.cjs --only ptero-js && pm2 save --force
 *   Remote Node VPS: pm2 start ecosystem.config.cjs --only astro-node && pm2 save --force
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
            max_restarts: 50,
            min_uptime: '5s',
            kill_timeout: 12000,
            env: {
                NODE_ENV: 'production',
            },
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
            max_restarts: 100,
            min_uptime: '5s',
            kill_timeout: 15000,
            env: {
                NODE_ENV: 'production',
            },
        },
    ],
};
