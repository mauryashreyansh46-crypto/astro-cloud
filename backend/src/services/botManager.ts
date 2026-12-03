import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { config } from '../config/index';
import { db } from '../database/connection';
import { processManager } from '../processes/ServerProcessManager';
import { logger } from '../utils/logger';

export type BotPermission =
    | 'list_servers'
    | 'server_info'
    | 'power_control'
    | 'create_server'
    | 'delete_server';

interface RunningBot {
    id: number;
    ws: WebSocket | null;
    heartbeatTimer: NodeJS.Timeout | null;
    seq: number | null;
    status: 'online' | 'connecting' | 'offline' | 'error';
    username?: string;
    lastError?: string;
}

class DiscordBotManager {
    private bots = new Map<number, RunningBot>();

    getLiveStatus(id: number): { status: string; username?: string; lastError?: string } {
        const b = this.bots.get(id);
        return b ? { status: b.status, username: b.username, lastError: b.lastError } : { status: 'offline' };
    }

    private async sendReply(token: string, channelId: string, content: string): Promise<void> {
        await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bot ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ content: content.slice(0, 1950) }),
        }).catch(() => {});
    }

    private async handleCommand(botRow: any, msg: any): Promise<void> {
        if (msg.author?.bot) return;
        const prefix = String(botRow.prefix || '!');
        const raw = String(msg.content || '').trim();
        if (!raw.startsWith(prefix)) return;

        if (botRow.guild_id && msg.guild_id && String(msg.guild_id) !== String(botRow.guild_id)) {
            return;
        }

        let perms: string[] = [];
        try {
            perms = JSON.parse(botRow.permissions || '[]');
        } catch {
            perms = [];
        }

        const args = raw.slice(prefix.length).trim().split(/\s+/);
        const cmd = (args.shift() || '').toLowerCase();
        const channelId = msg.channel_id;
        const token = botRow.token;

        if (cmd === 'help') {
            const lines = [
                `**Astro Cloud Bot (${botRow.name})** — Prefix: \`${prefix}\``,
                `• \`${prefix}servers\` — List servers`,
                `• \`${prefix}info <name>\` — Server status & IP`,
                `• \`${prefix}power <name> <start|stop|restart>\` — Power control`,
                `• \`${prefix}create-server <name> <owner_username> [paper|purpur|vanilla]\` — Deploy MC server`,
                `• \`${prefix}delete-server <name>\` — Delete server`,
                `Enabled Perms: ${perms.join(', ') || 'none'}`,
            ];
            await this.sendReply(token, channelId, lines.join('\n'));
            return;
        }

        if (cmd === 'servers') {
            if (!perms.includes('list_servers')) {
                await this.sendReply(token, channelId, 'Permission `list_servers` is disabled for this bot.');
                return;
            }
            const rows = await db.query<any>(
                `SELECT s.name, s.uuidShort, s.minekub_endpoint, s.custom_domain, a.ip, a.port
                 FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id ORDER BY s.id DESC LIMIT 15`
            );
            if (!rows.length) {
                await this.sendReply(token, channelId, 'No servers found on Astro Cloud.');
                return;
            }
            const list = rows
                .map((r) => `• **${r.name}** (\`${r.uuidShort}\`) — IP: \`${r.custom_domain || r.minekub_endpoint || `${r.ip}:${r.port}`}\``)
                .join('\n');
            await this.sendReply(token, channelId, `**Astro Cloud Servers:**\n${list}`);
            return;
        }

        if (cmd === 'info') {
            if (!perms.includes('server_info')) {
                await this.sendReply(token, channelId, 'Permission `server_info` is disabled for this bot.');
                return;
            }
            const target = args[0];
            if (!target) {
                await this.sendReply(token, channelId, `Usage: \`${prefix}info <server_name_or_id>\``);
                return;
            }
            const srv = await db.queryOne<any>(
                `SELECT s.*, a.ip, a.port, n.name AS node_name FROM servers s
                 LEFT JOIN allocations a ON a.id = s.allocation_id
                 LEFT JOIN nodes n ON n.id = s.node_id
                 WHERE LOWER(s.name) = ? OR LOWER(s.uuidShort) = ? LIMIT 1`,
                [target.toLowerCase(), target.toLowerCase()]
            );
            if (!srv) {
                await this.sendReply(token, channelId, `Server \`${target}\` not found.`);
                return;
            }
            const st = processManager.getState(srv.uuid);
            const ip = srv.custom_domain || srv.minekub_endpoint || `${srv.ip}:${srv.port}`;
            await this.sendReply(
                token,
                channelId,
                `**${srv.name}** (\`${srv.uuidShort}\`)\n• State: **${st}**\n• Node: ${srv.node_name}\n• RAM: ${srv.memory || 'Unlimited'} MiB\n• Public IP: \`${ip}\``
            );
            return;
        }

        if (cmd === 'power') {
            if (!perms.includes('power_control')) {
                await this.sendReply(token, channelId, 'Permission `power_control` is disabled for this bot.');
                return;
            }
            const target = args[0];
            const signal = (args[1] || '').toLowerCase() as 'start' | 'stop' | 'restart';
            if (!target || !['start', 'stop', 'restart'].includes(signal)) {
                await this.sendReply(token, channelId, `Usage: \`${prefix}power <server> <start|stop|restart>\``);
                return;
            }
            const srv = await db.queryOne<any>(
                'SELECT id, name FROM servers WHERE LOWER(name) = ? OR LOWER(uuidShort) = ? LIMIT 1',
                [target.toLowerCase(), target.toLowerCase()]
            );
            if (!srv) {
                await this.sendReply(token, channelId, `Server \`${target}\` not found.`);
                return;
            }
            await processManager.handlePowerAction(srv.id, signal);
            await this.sendReply(token, channelId, `Sent **${signal}** signal to **${srv.name}**!`);
            return;
        }

        if (cmd === 'create-server') {
            if (!perms.includes('create_server')) {
                await this.sendReply(token, channelId, 'Permission `create_server` is disabled for this bot.');
                return;
            }
            const name = args[0];
            const ownerName = args[1];
            const sw = (args[2] || 'paper').toLowerCase();
            if (!name || !ownerName) {
                await this.sendReply(token, channelId, `Usage: \`${prefix}create-server <name> <owner_username> [paper|purpur|vanilla]\``);
                return;
            }
            const owner = await db.queryOne<any>('SELECT id FROM users WHERE LOWER(username) = ?', [ownerName.toLowerCase()]);
            if (!owner) {
                await this.sendReply(token, channelId, `User \`${ownerName}\` not found.`);
                return;
            }
            const alloc = await db.queryOne<any>('SELECT * FROM allocations WHERE node_id = 1 AND server_id IS NULL ORDER BY port ASC LIMIT 1');
            if (!alloc) {
                await this.sendReply(token, channelId, 'No free port allocations available on Local Node.');
                return;
            }
            const egg =
                (await db.queryOne<any>('SELECT * FROM eggs WHERE LOWER(software_type) = ?', [sw])) ||
                (await db.queryOne<any>('SELECT * FROM eggs ORDER BY id ASC LIMIT 1'));
            const uuid = crypto.randomUUID();
            const ins = await db.execute(
                `INSERT INTO servers (uuid, uuidShort, node_id, name, description, status, skip_scripts, owner_id, memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id, startup, image, allocation_limit, database_limit, backup_limit, installed_at)
                 VALUES (?, ?, 1, ?, 'Created via Discord Bot', 'installing', 0, ?, 2048, 0, 10240, 500, 0, 0, ?, ?, ?, ?, 'java:auto', 2, 0, 5, CURRENT_TIMESTAMP)`,
                [uuid, uuid.split('-')[0], name, owner.id, alloc.id, egg.nest_id, egg.id, egg.startup]
            );
            await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [ins.insertId, alloc.id]);
            fs.mkdirSync(path.join(config.paths.serversDir, uuid), { recursive: true });
            processManager.installServer(ins.insertId).catch(() => {});
            await this.sendReply(token, channelId, `Server **${name}** (\`${uuid.split('-')[0]}\`) created & installing (${egg.name})!`);
            return;
        }

        if (cmd === 'delete-server') {
            if (!perms.includes('delete_server')) {
                await this.sendReply(token, channelId, 'Permission `delete_server` is disabled for this bot.');
                return;
            }
            const target = args[0];
            const srv = await db.queryOne<any>(
                'SELECT * FROM servers WHERE LOWER(name) = ? OR LOWER(uuidShort) = ? LIMIT 1',
                [(target || '').toLowerCase(), (target || '').toLowerCase()]
            );
            if (!srv) {
                await this.sendReply(token, channelId, `Server \`${target}\` not found.`);
                return;
            }
            await processManager.stopServer(srv.id, true);
            await db.execute('UPDATE allocations SET server_id = NULL WHERE server_id = ?', [srv.id]);
            await db.execute('DELETE FROM servers WHERE id = ?', [srv.id]);
            fs.rmSync(path.join(config.paths.serversDir, srv.uuid), { recursive: true, force: true });
            await this.sendReply(token, channelId, `Deleted server **${srv.name}**.`);
        }
    }

    async startBot(botId: number): Promise<void> {
        await this.stopBot(botId);
        const row = await db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [botId]);
        if (!row || !row.token) throw new Error('Bot not found or missing token');

        const state: RunningBot = { id: botId, ws: null, heartbeatTimer: null, seq: null, status: 'connecting' };
        this.bots.set(botId, state);
        await db.execute("UPDATE discord_bots SET status = 'connecting' WHERE id = ?", [botId]);

        const ws = new WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
        state.ws = ws;

        ws.on('message', (raw) => {
            try {
                const payload = JSON.parse(raw.toString());
                if (payload.s !== null && payload.s !== undefined) state.seq = payload.s;

                if (payload.op === 10) {
                    const interval = Number(payload.d?.heartbeat_interval || 41250);
                    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
                    state.heartbeatTimer = setInterval(() => {
                        if (ws.readyState === WebSocket.OPEN) {
                            ws.send(JSON.stringify({ op: 1, d: state.seq }));
                        }
                    }, interval);

                    ws.send(
                        JSON.stringify({
                            op: 2,
                            d: {
                                token: row.token,
                                intents: 33281,
                                properties: { os: 'linux', browser: 'astro-cloud', device: 'astro-cloud' },
                            },
                        })
                    );
                } else if (payload.t === 'READY') {
                    state.status = 'online';
                    state.username = payload.d?.user?.username || row.name;
                    void db.execute("UPDATE discord_bots SET status = 'online' WHERE id = ?", [botId]);
                    logger.info('Discord bot connected', { botId, username: state.username });
                } else if (payload.t === 'MESSAGE_CREATE') {
                    void db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [botId]).then((latest) => {
                        if (latest) void this.handleCommand(latest, payload.d);
                    });
                }
            } catch {
                // ignore malformed gateway frame
            }
        });

        ws.on('close', (code, reason) => {
            if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
            const reasonText = reason?.toString() || '';
            if (code === 4004) {
                state.status = 'error';
                state.lastError = 'Invalid Bot Token (use Bot -> Reset Token, not Client Secret).';
            } else if (code === 4014) {
                state.status = 'error';
                state.lastError = 'Enable MESSAGE CONTENT INTENT in Discord Developer Portal -> Bot!';
            } else if (code !== 1000 && code !== 1001) {
                state.status = 'error';
                state.lastError = `Discord Gateway closed (${code}${reasonText ? `: ${reasonText}` : ''})`;
            } else {
                state.status = 'offline';
            }
            void db.execute('UPDATE discord_bots SET status = ? WHERE id = ?', [state.status, botId]);
        });

        ws.on('error', (err) => {
            state.status = 'error';
            state.lastError = err.message;
        });
    }

    async stopBot(botId: number): Promise<void> {
        const state = this.bots.get(botId);
        if (state) {
            if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
            try { state.ws?.close(); } catch {}
            this.bots.delete(botId);
        }
        await db.execute("UPDATE discord_bots SET status = 'offline' WHERE id = ?", [botId]).catch(() => {});
    }

    async bootAllSavedBots(): Promise<void> {
        try {
            const rows = await db.query<any>("SELECT id FROM discord_bots WHERE status = 'online'");
            for (const r of rows) {
                void this.startBot(r.id).catch(() => {});
            }
        } catch {
            // table may not exist prior to migration
        }
    }
}

export const botManager = new DiscordBotManager();
