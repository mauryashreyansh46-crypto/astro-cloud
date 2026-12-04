import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { config } from '../config/index';
import { db } from '../database/connection';
import { processManager } from '../processes/ServerProcessManager';
import { logger } from '../utils/logger';

export interface BotCustomCommands {
    help?: string;
    servers?: string;
    info?: string;
    manage?: string;
    power?: string;
    create?: string;
    delete?: string;
    suspend?: string;
    unsuspend?: string;
    admin_add?: string;
    announce?: string;
    panel?: string;
    dm_everyone?: string;
    edit_panel_link?: string;
}

const DEFAULT_CMDS: Required<BotCustomCommands> = {
    help: 'help',
    servers: 'servers',
    info: 'info',
    manage: 'manage',
    power: 'power',
    create: 'mc-create',
    delete: 'mc-delete',
    suspend: 'suspend',
    unsuspend: 'unsuspend',
    admin_add: 'admin-add',
    announce: 'announce',
    panel: 'panel',
    dm_everyone: 'dm-everyone',
    edit_panel_link: 'editpanellink',
};

interface RunningBot {
    id: number;
    ws: WebSocket | null;
    heartbeatTimer: NodeJS.Timeout | null;
    presenceTimer: NodeJS.Timeout | null;
    seq: number | null;
    status: 'online' | 'connecting' | 'offline' | 'error';
    username?: string;
    lastError?: string;
}

class DiscordBotManager {
    private bots = new Map<number, RunningBot>();
    private expiryTimer: NodeJS.Timeout | null = null;

    getLiveStatus(id: number): { status: string; username?: string; lastError?: string } {
        const b = this.bots.get(id);
        return b ? { status: b.status, username: b.username, lastError: b.lastError } : { status: 'offline' };
    }

    private parseCmds(raw: string | null | undefined): Required<BotCustomCommands> {
        try {
            const parsed = JSON.parse(raw || '{}');
            return { ...DEFAULT_CMDS, ...parsed };
        } catch {
            return { ...DEFAULT_CMDS };
        }
    }

    private isBotAdmin(botRow: any, discordUserId: string): boolean {
        if (!discordUserId) return false;
        if (botRow.primary_admin_id && String(botRow.primary_admin_id) === String(discordUserId)) return true;
        try {
            const list = JSON.parse(botRow.admin_ids || '[]') as string[];
            return list.includes(String(discordUserId));
        } catch {
            return false;
        }
    }

    private async sendChannel(token: string, channelId: string, body: Record<string, unknown>): Promise<void> {
        await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }).catch(() => {});
    }

    private dmChannels = new Map<string, string>();

    private async sendDM(token: string, discordUserId: string, body: Record<string, unknown>): Promise<boolean> {
        try {
            let chId = this.dmChannels.get(discordUserId);
            if (!chId) {
                const chRes = await fetch('https://discord.com/api/v10/users/@me/channels', {
                    method: 'POST',
                    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ recipient_id: discordUserId }),
                });
                if (chRes.status === 429) {
                    const rl = (await chRes.json().catch(() => ({}))) as { retry_after?: number };
                    await new Promise((r) => setTimeout(r, Math.ceil((rl.retry_after || 1) * 1000)));
                    return this.sendDM(token, discordUserId, body);
                }
                if (!chRes.ok) return false;
                const ch = (await chRes.json()) as { id?: string };
                if (!ch.id) return false;
                chId = ch.id;
                this.dmChannels.set(discordUserId, chId);
            }
            const mRes = await fetch(`https://discord.com/api/v10/channels/${chId}/messages`, {
                method: 'POST',
                headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (mRes.status === 429) {
                const rl = (await mRes.json().catch(() => ({}))) as { retry_after?: number };
                await new Promise((r) => setTimeout(r, Math.ceil((rl.retry_after || 1) * 1000)));
                await this.sendChannel(token, chId, body);
            }
            return mRes.ok || mRes.status === 429;
        } catch {
            return false;
        }
    }

    private async buildManagePayload(srv: any) {
        const st = processManager.getState(srv.uuid);
        const hostIp = srv.ip && srv.ip !== '0.0.0.0' ? srv.ip : (srv.node_fqdn || '127.0.0.1');
        const ip = srv.custom_domain || srv.minekub_endpoint || `${hostIp}:${srv.port || 25565}`;
        let expText = 'Lifetime (No Expiry)';
        if (srv.expires_at) {
            const msLeft = new Date(srv.expires_at.includes('T') ? srv.expires_at : srv.expires_at.replace(' ', 'T') + 'Z').getTime() - Date.now();
            const daysLeft = Math.max(0, Math.ceil(msLeft / 86_400_000));
            expText = `${srv.expires_at} (${daysLeft} days left)`;
        }
        const color = st === 'running' ? 0x10b981 : srv.status === 'suspended' ? 0xef4444 : 0xf59e0b;

        return {
            embeds: [
                {
                    title: `Minecraft Server — ${srv.name}`,
                    color,
                    description: `Managing instance \`${srv.uuidShort}\` on **${srv.node_name || 'Local Node'}**`,
                    fields: [
                        { name: 'Status', value: srv.status === 'suspended' ? 'SUSPENDED' : st.toUpperCase(), inline: true },
                        { name: 'Software', value: `${srv.egg_name || 'Paper'}`, inline: true },
                        { name: 'Public IP', value: `\`${ip}\``, inline: false },
                        { name: 'Allocated Resources', value: `RAM: ${srv.memory || 'Unlimited'} MiB | Disk: ${srv.disk || 'Unlimited'} MiB`, inline: false },
                        { name: 'Expiration', value: expText, inline: false },
                    ],
                    footer: { text: 'Astro Cloud • Live Server Manager' },
                    timestamp: new Date().toISOString(),
                },
            ],
            components: [
                {
                    type: 1,
                    components: [
                        { type: 2, style: 3, label: 'Start', custom_id: `ac:power:${srv.id}:start` },
                        { type: 2, style: 4, label: 'Stop', custom_id: `ac:power:${srv.id}:stop` },
                        { type: 2, style: 1, label: 'Restart', custom_id: `ac:power:${srv.id}:restart` },
                        { type: 2, style: 2, label: 'Refresh', custom_id: `ac:refresh:${srv.id}` },
                    ],
                },
            ],
        };
    }

    private async registerSlashCommands(botRow: any, appId?: string): Promise<void> {
        if (!appId) return;
        const cmds = this.parseCmds(botRow.custom_commands);
        const sanitize = (s: string, fallback: string) => (s || fallback).toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32) || fallback;
        const slashDefs = [
            {
                name: sanitize(cmds.create, 'mc-create'),
                description: 'Create & deploy a new Minecraft server',
                options: [
                    { name: 'name', description: 'Server name (e.g. pinehut)', type: 3, required: true },
                    { name: 'owner', description: 'Owner Discord @user or username', type: 3, required: true },
                    {
                        name: 'software',
                        description: 'Server software',
                        type: 3,
                        required: false,
                        choices: [
                            { name: 'Paper', value: 'paper' },
                            { name: 'Purpur', value: 'purpur' },
                            { name: 'Vanilla', value: 'vanilla' },
                            { name: 'Fabric', value: 'fabric' },
                            { name: 'Forge', value: 'forge' },
                        ],
                    },
                    { name: 'version', description: 'Minecraft version (e.g. latest or 1.21.11)', type: 3, required: false },
                    { name: 'ram_mb', description: 'RAM in MiB (e.g. 3000)', type: 4, required: false },
                    { name: 'disk_mb', description: 'Disk in MiB (e.g. 5000)', type: 4, required: false },
                    { name: 'days', description: 'Duration in days (0 = lifetime)', type: 4, required: false },
                    { name: 'autostart', description: 'Auto-start after install?', type: 5, required: false },
                ],
            },
            {
                name: sanitize(cmds.manage, 'manage'),
                description: 'Manage a Minecraft server (Start/Stop/Restart)',
                options: [{ name: 'server', description: 'Server name or short ID', type: 3, required: true }],
            },
            { name: sanitize(cmds.servers, 'servers'), description: 'List all Astro Cloud servers' },
            {
                name: sanitize(cmds.suspend, 'suspend'),
                description: 'Suspend a server (Admin only)',
                options: [{ name: 'server', description: 'Server name or short ID', type: 3, required: true }],
            },
            {
                name: sanitize(cmds.unsuspend, 'unsuspend'),
                description: 'Unsuspend a server (Admin only)',
                options: [
                    { name: 'server', description: 'Server name or short ID', type: 3, required: true },
                    { name: 'days', description: 'Extra days to add (default 30)', type: 4, required: false },
                ],
            },
            {
                name: sanitize(cmds.admin_add, 'admin-add'),
                description: 'Grant Bot Admin to a Discord user',
                options: [{ name: 'user', description: 'Discord user to promote', type: 6, required: true }],
            },
            {
                name: sanitize(cmds.announce, 'announce'),
                description: 'Send an announcement to all server owners (Admin only)',
                options: [{ name: 'message', description: 'Announcement text', type: 3, required: true }],
            },
            { name: sanitize(cmds.help, 'help'), description: 'Show Astro Cloud Bot commands' },
            { name: 'panel', description: 'Get the Astro Cloud Panel link' },
        ];
        const headers = { Authorization: `Bot ${botRow.token}`, 'Content-Type': 'application/json' };
        try {
            if (botRow.guild_id) {
                await fetch(`https://discord.com/api/v10/applications/${appId}/guilds/${botRow.guild_id}/commands`, {
                    method: 'PUT', headers, body: JSON.stringify(slashDefs),
                });
            }
            await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
                method: 'PUT', headers, body: JSON.stringify(slashDefs),
            });
        } catch {
            // ignore slash registration failures
        }
    }

    private createDrafts = new Map<string, { targetId: string; software: string; nodeId: number }>();

    private async handleInteraction(botRow: any, interaction: any): Promise<void> {
        if (interaction.type === 2) {
            const prefix = String(botRow.prefix || '!');
            const cmdName = String(interaction.data?.name || '');
            const opts = Array.isArray(interaction.data?.options) ? interaction.data.options : [];
            const argStr = opts.map((o: any) => (o.type === 6 ? `<@${o.value}>` : String(o.value))).join(' ');
            const syntheticMsg = {
                content: `${prefix}${cmdName} ${argStr}`.trim(),
                author: interaction.member?.user || interaction.user,
                channel_id: interaction.channel_id,
                guild_id: interaction.guild_id,
            };
            await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 4, data: { content: `Running \`/${cmdName}\`...`, flags: 64 } }),
            }).catch(() => {});
            await this.handleCommand(botRow, syntheticMsg);
            return;
        }
        if (interaction.type === 5) {
            const customId = String(interaction.data?.custom_id || '');
            if (customId.startsWith('ac:wiz:submit:')) {
                const [, , , authorId, targetId] = customId.split(':');
                const draft = this.createDrafts.get(`${authorId}:${targetId}`) || { targetId, software: 'paper', nodeId: 0 };
                const vals: Record<string, string> = {};
                for (const rowComp of interaction.data?.components || []) {
                    for (const c of rowComp.components || []) vals[c.custom_id] = String(c.value || '').trim();
                }
                const prefix = String(botRow.prefix || '!');
                const cmds = this.parseCmds(botRow.custom_commands);
                const sName = (vals.name || 'mc-server').replace(/\s+/g, '-');
                const sVer = vals.version || 'latest';
                const sRam = vals.ram_mb || '2048';
                const sDisk = vals.disk_mb || '5000';
                const sDays = vals.days || '30';
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: 4, data: { content: `Deploying **${sName}** (${draft.software} ${sVer})...`, flags: 64 } }),
                }).catch(() => {});
                await this.handleCommand(botRow, {
                    content: `${prefix}${cmds.create} ${sName} <@${targetId}> ${draft.software} ${sVer} ${sRam} ${sDisk} ${sDays} true ${draft.nodeId || 1}`,
                    author: interaction.member?.user || interaction.user,
                    channel_id: interaction.channel_id,
                    guild_id: interaction.guild_id,
                });
                return;
            }
        }
        const customId = String(interaction.data?.custom_id || '');
        if (customId.startsWith('ac:wiz:')) {
            const [, , action, authorId, targetId] = customId.split(':');
            const key = `${authorId}:${targetId}`;
            const draft = this.createDrafts.get(key) || { targetId, software: 'paper', nodeId: 0 };
            if (action === 'sw') {
                draft.software = String(interaction.data?.values?.[0] || 'paper');
                this.createDrafts.set(key, draft);
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 6 }),
                }).catch(() => {});
                return;
            }
            if (action === 'node') {
                draft.nodeId = Number(interaction.data?.values?.[0] || 0);
                this.createDrafts.set(key, draft);
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 6 }),
                }).catch(() => {});
                return;
            }
            if (action === 'modal') {
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        type: 9,
                        data: {
                            custom_id: `ac:wiz:submit:${authorId}:${targetId}`,
                            title: 'Deploy Minecraft Server',
                            components: [
                                { type: 1, components: [{ type: 4, custom_id: 'name', label: 'Server Name', style: 1, placeholder: 'pinehut', required: true }] },
                                { type: 1, components: [{ type: 4, custom_id: 'version', label: 'Minecraft Version', style: 1, value: 'latest', required: true }] },
                                { type: 1, components: [{ type: 4, custom_id: 'ram_mb', label: 'RAM (MiB)', style: 1, value: '3000', required: true }] },
                                { type: 1, components: [{ type: 4, custom_id: 'disk_mb', label: 'Disk (MiB)', style: 1, value: '5000', required: true }] },
                                { type: 1, components: [{ type: 4, custom_id: 'days', label: 'Duration Days (0 = Lifetime)', style: 1, value: '30', required: true }] },
                            ],
                        },
                    }),
                }).catch(() => {});
                return;
            }
        }
        if (!customId.startsWith('ac:')) return;
        const parts = customId.split(':');
        const kind = parts[1];
        const serverId = Number(parts[2]);
        const signal = parts[3] as 'start' | 'stop' | 'restart';

        const srv = await db.queryOne<any>(
            `SELECT s.*, a.ip, a.port, n.name AS node_name, e.name AS egg_name
             FROM servers s
             LEFT JOIN allocations a ON a.id = s.allocation_id
             LEFT JOIN nodes n ON n.id = s.node_id
             LEFT JOIN eggs e ON e.id = s.egg_id
             WHERE s.id = ?`,
            [serverId]
        );
        if (!srv) return;

        if (kind === 'power') {
            if (srv.status === 'suspended') {
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: 4, data: { content: 'Server is SUSPENDED.', flags: 64 } }),
                }).catch(() => {});
                return;
            }
            await processManager.handlePowerAction(srv.id, signal).catch(() => {});
        }

        const updated = await this.buildManagePayload(srv);
        await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 7, data: updated }),
        }).catch(() => {});
    }

    private async getPublicAppUrl(): Promise<string> {
        try {
            const row = await db.queryOne<{ value: string }>("SELECT value FROM settings WHERE `key` = 'settings:app:url' LIMIT 1");
            if (row?.value && row.value.trim()) return row.value.trim().replace(/\/+$/, '');
        } catch {}
        return config.appUrl.replace(/\/+$/, '');
    }

    private async handleCommand(botRow: any, msg: any): Promise<void> {
        if (msg.author?.bot) return;
        const prefix = String(botRow.prefix || '!');
        const raw = String(msg.content || '').trim();
        if (!raw.startsWith(prefix)) return;
        if (botRow.guild_id && msg.guild_id && String(msg.guild_id) !== String(botRow.guild_id)) return;

        let perms: string[] = [];
        try { perms = JSON.parse(botRow.permissions || '[]'); } catch { perms = []; }
        const cmds = this.parseCmds(botRow.custom_commands);
        const args = raw.slice(prefix.length).trim().split(/\s+/);
        let cmd = (args.shift() || '').toLowerCase();
        // Friendly command aliases so common variations always work
        if (['list', 'list-server', 'list_server', 'list-servers', 'list_servers'].includes(cmd)) cmd = cmds.servers;
        if (['create-mc', 'create-server', 'create'].includes(cmd)) cmd = cmds.create;
        if (['add-admin', 'add_admin', 'admin'].includes(cmd)) cmd = cmds.admin_add;
        const channelId = msg.channel_id;
        const token = botRow.token;
        const authorId = String(msg.author?.id || '');
        const isAdmin = this.isBotAdmin(botRow, authorId);

        if (cmd === cmds.help) {
            await this.sendChannel(token, channelId, {
                embeds: [
                    {
                        title: `Astro Cloud Bot — ${botRow.name}`,
                        color: 0x3b82f6,
                        description: `Prefix: \`${prefix}\` | Use \`${prefix}${cmds.manage}\` to control servers.`,
                        fields: [
                            { name: 'User Commands', value: `\`${prefix}${cmds.servers}\` (or \`${prefix}list\`) • \`${prefix}${cmds.info} <name>\` • \`${prefix}${cmds.manage} <name>\` • \`${prefix}panel\``, inline: false },
                            { name: 'Admin Commands', value: `\`${prefix}${cmds.create} [@user]\` (Interactive Wizard)\n\`${prefix}${cmds.suspend} <name>\` • \`${prefix}${cmds.unsuspend} <name> [days]\`\n\`${prefix}${cmds.admin_add} @user\` • \`${prefix}${cmds.announce} <msg>\` • \`${prefix}dm-everyone <msg>\``, inline: false },
                            { name: 'Slash Commands', value: `\`/${cmds.create}\` • \`/${cmds.manage}\` • \`/${cmds.servers}\` • \`/panel\` • \`/${cmds.help}\``, inline: false },
                        ],
                    },
                ],
            });
            return;
        }

        if (cmd === cmds.panel) {
            const customRow = await db.queryOne<{ value: string }>("SELECT value FROM settings WHERE `key` = 'settings:bot:panel_message' LIMIT 1").catch(() => null);
            const publicUrl = await this.getPublicAppUrl();
            const desc = customRow?.value?.trim()
                ? customRow.value.trim()
                : `Open Panel: ${publicUrl}\nRegister: ${publicUrl}/auth/register`;
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Astro Cloud Panel', color: 0x06b6d4, description: desc }],
            });
            return;
        }

        if (cmd === cmds.edit_panel_link) {
            if (!isAdmin) return;
            const newMsg = args.join(' ').trim();
            if (!newMsg) {
                await this.sendChannel(token, channelId, { content: `Usage: \`${prefix}${cmds.edit_panel_link} <panel link or message>\`` });
                return;
            }
            await db.execute(
                "INSERT INTO settings (`key`, value) VALUES ('settings:bot:panel_message', ?) ON CONFLICT(`key`) DO UPDATE SET value = excluded.value",
                [newMsg]
            ).catch(async () => {
                await db.execute("UPDATE settings SET value = ? WHERE `key` = 'settings:bot:panel_message'", [newMsg]);
            });
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Panel Link Updated', color: 0x10b981, description: `Updated \`${prefix}${cmds.panel}\` message to:\n${newMsg}` }],
            });
            return;
        }

        if (cmd === cmds.admin_add) {
            if (!isAdmin && botRow.primary_admin_id) {
                await this.sendChannel(token, channelId, { content: 'Only the Primary Bot Admin can add admins.' });
                return;
            }
            if (!botRow.primary_admin_id && authorId) {
                await db.execute('UPDATE discord_bots SET primary_admin_id = ? WHERE id = ?', [authorId, botRow.id]);
            }
            const mention = (args[0] || '').replace(/[<@!>]/g, '');
            if (!mention) {
                await this.sendChannel(token, channelId, { content: `Usage: \`${prefix}${cmds.admin_add} @user\`` });
                return;
            }
            const list: string[] = JSON.parse(botRow.admin_ids || '[]');
            if (!list.includes(mention)) list.push(mention);
            await db.execute('UPDATE discord_bots SET admin_ids = ? WHERE id = ?', [JSON.stringify(list), botRow.id]);
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Admin Added', color: 0x10b981, description: `<@${mention}> is now a Bot Admin!` }],
            });
            return;
        }

        if (cmd === cmds.servers) {
            if (!perms.includes('list_servers')) return;
            const rows = await db.query<any>(
                `SELECT s.name, s.uuidShort, s.status, s.minekub_endpoint, s.custom_domain, a.ip, a.port
                 FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id ORDER BY s.id DESC LIMIT 15`
            );
            const desc = rows.length
                ? rows.map((r) => `• **${r.name}** (\`${r.uuidShort}\`) — \`${r.custom_domain || r.minekub_endpoint || `${r.ip}:${r.port}`}\` ${r.status === 'suspended' ? '[SUSPENDED]' : ''}`).join('\n')
                : 'No servers found.';
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Astro Cloud Servers', color: 0x06b6d4, description: desc }],
            });
            return;
        }

        if (cmd === cmds.manage || cmd === cmds.info) {
            if (!perms.includes('server_info')) return;
            const target = args[0];
            const srv = target
                ? await db.queryOne<any>(
                      `SELECT s.*, a.ip, a.port, n.name AS node_name, n.fqdn AS node_fqdn, e.name AS egg_name
                       FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id LEFT JOIN nodes n ON n.id = s.node_id LEFT JOIN eggs e ON e.id = s.egg_id
                       WHERE LOWER(s.name) = ? OR LOWER(s.uuidShort) = ? LIMIT 1`,
                      [target.toLowerCase(), target.toLowerCase()]
                  )
                : await db.queryOne<any>(
                      `SELECT s.*, a.ip, a.port, n.name AS node_name, n.fqdn AS node_fqdn, e.name AS egg_name
                       FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id LEFT JOIN nodes n ON n.id = s.node_id LEFT JOIN eggs e ON e.id = s.egg_id
                       WHERE s.owner_discord_id = ? ORDER BY s.id DESC LIMIT 1`,
                      [authorId]
                  );
            if (!srv) {
                await this.sendChannel(token, channelId, { content: `Server not found. Pass a server name: \`${prefix}${cmd} <name>\`` });
                return;
            }
            await this.sendChannel(token, channelId, await this.buildManagePayload(srv));
            return;
        }

        if (cmd === cmds.power) {
            if (!perms.includes('power_control')) return;
            const target = args[0];
            const signal = (args[1] || '').toLowerCase() as 'start' | 'stop' | 'restart';
            if (!target || !['start', 'stop', 'restart'].includes(signal)) {
                await this.sendChannel(token, channelId, { content: `Usage: \`${prefix}${cmds.power} <server> <start|stop|restart>\`` });
                return;
            }
            const srv = await db.queryOne<any>('SELECT id, name, status FROM servers WHERE LOWER(name) = ? OR LOWER(uuidShort) = ? LIMIT 1', [
                target.toLowerCase(),
                target.toLowerCase(),
            ]);
            if (!srv) return;
            if (srv.status === 'suspended') {
                await this.sendChannel(token, channelId, { content: `**${srv.name}** is suspended.` });
                return;
            }
            await processManager.handlePowerAction(srv.id, signal);
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Power Action', color: 0x10b981, description: `Sent **${signal}** to **${srv.name}**.` }],
            });
            return;
        }

        if (cmd === cmds.create) {
            if (!perms.includes('create_server') || !isAdmin) {
                await this.sendChannel(token, channelId, { content: 'Admin permission required to create servers.' });
                return;
            }
            const name = args[0];
            const targetArg = args[1] || '';
            const sw = (args[2] || 'paper').toLowerCase();
            const mcVer = args[3] || 'latest';
            const ramMb = Math.max(0, Number(args[4] || 2048));
            const diskMb = Math.max(0, Number(args[5] || 10240));
            const days = Math.max(0, Number(args[6] || 30));
            const autoStart = args[7] === 'true';
            const targetNodeId = Math.max(1, Number(args[8] || 1));

            if (!name || !targetArg) {
                const rawTarget = (name && name.startsWith('<@') ? name : targetArg) || `<@${authorId}>`;
                const targetId = rawTarget.replace(/[<@!>]/g, '') || authorId;
                this.createDrafts.set(`${authorId}:${targetId}`, { targetId, software: 'paper', nodeId: 0 });
                const nodes = await db.query<any>('SELECT id, name, fqdn FROM nodes ORDER BY id ASC LIMIT 25');
                const nodeOptions = nodes.length
                    ? nodes.map((n: any) => ({ label: n.name, value: String(n.id), description: n.fqdn || 'Node' }))
                    : [{ label: 'Local Node', value: '0', description: 'Default local node' }];
                await this.sendChannel(token, channelId, {
                    embeds: [{
                        title: 'Minecraft Server Creation',
                        color: 0x3b82f6,
                        description: `Creating server for <@${targetId}>.\n1. Choose **Software** & **Node** below.\n2. Click **Enter Specs & Deploy** to fill Name, Version, RAM, Disk & Days.`,
                    }],
                    components: [
                        {
                            type: 1,
                            components: [{
                                type: 3,
                                custom_id: `ac:wiz:sw:${authorId}:${targetId}`,
                                placeholder: 'Select Server Software (default: Paper)',
                                options: [
                                    { label: 'Paper', value: 'paper', description: 'High performance Bukkit/Spigot fork' },
                                    { label: 'Purpur', value: 'purpur', description: 'Optimized Paper fork' },
                                    { label: 'Vanilla', value: 'vanilla', description: 'Official Mojang server' },
                                    { label: 'Fabric', value: 'fabric', description: 'Lightweight modding' },
                                    { label: 'Forge', value: 'forge', description: 'Classic modding' },
                                ],
                            }],
                        },
                        {
                            type: 1,
                            components: [{
                                type: 3,
                                custom_id: `ac:wiz:node:${authorId}:${targetId}`,
                                placeholder: 'Select a Node for the Server',
                                options: nodeOptions,
                            }],
                        },
                        {
                            type: 1,
                            components: [{
                                type: 2,
                                style: 1,
                                label: 'Enter Specs & Deploy',
                                custom_id: `ac:wiz:modal:${authorId}:${targetId}`,
                            }],
                        },
                    ],
                });
                return;
            }

            const discordMentionId = targetArg.match(/^<@!?(\d+)>$/)?.[1] || null;
            let owner = discordMentionId
                ? await db.queryOne<any>('SELECT id, username FROM users ORDER BY id ASC LIMIT 1')
                : await db.queryOne<any>('SELECT id, username FROM users WHERE LOWER(username) = ?', [targetArg.toLowerCase()]);
            if (!owner) {
                owner = await db.queryOne<any>('SELECT id, username FROM users ORDER BY id ASC LIMIT 1');
            }
            const alloc = (await db.queryOne<any>('SELECT * FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port ASC LIMIT 1', [targetNodeId]))
                || (await db.queryOne<any>('SELECT * FROM allocations WHERE server_id IS NULL ORDER BY port ASC LIMIT 1'));
            if (!alloc) {
                await this.sendChannel(token, channelId, { content: 'No free port allocations available.' });
                return;
            }
            const realNodeId = Number(alloc.node_id || 1);
            const egg =
                (await db.queryOne<any>('SELECT * FROM eggs WHERE LOWER(software_type) = ?', [sw])) ||
                (await db.queryOne<any>('SELECT * FROM eggs ORDER BY id ASC LIMIT 1'));
            const uuid = crypto.randomUUID();
            const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ') : null;

            const ins = await db.execute(
                `INSERT INTO servers (uuid, uuidShort, node_id, name, description, status, skip_scripts, owner_id, memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id, startup, image, allocation_limit, database_limit, backup_limit, installed_at, expires_at, owner_discord_id)
                 VALUES (?, ?, ?, ?, 'Deployed via Discord Bot', 'installing', 0, ?, ?, 0, ?, 500, 0, 0, ?, ?, ?, ?, 'java:auto', 2, 0, 5, CURRENT_TIMESTAMP, ?, ?)`,
                [uuid, uuid.split('-')[0], realNodeId, name, owner.id, ramMb, diskMb, alloc.id, egg.nest_id, egg.id, egg.startup, expiresAt, discordMentionId]
            );
            await db.execute('UPDATE allocations SET server_id = ? WHERE id = ?', [ins.insertId, alloc.id]);
            const eggVars = await db.query<any>('SELECT * FROM egg_variables WHERE egg_id = ?', [egg.id]);
            for (const ev of eggVars) {
                await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
                    ins.insertId,
                    ev.id,
                    ev.env_variable === 'MINECRAFT_VERSION' ? mcVer : ev.default_value,
                ]);
            }
            fs.mkdirSync(path.join(config.paths.serversDir, uuid), { recursive: true });
            processManager
                .installServer(ins.insertId)
                .then(async () => {
                    if (autoStart) await processManager.startServer(ins.insertId).catch(() => {});
                })
                .catch(() => {});

            const publicUrl = discordMentionId ? await this.getPublicAppUrl() : '';
            await Promise.allSettled([
                this.sendChannel(token, channelId, {
                    embeds: [
                        {
                            title: 'Minecraft Server Created!',
                            color: 0x10b981,
                            fields: [
                                { name: 'Server', value: `${name} (\`${uuid.split('-')[0]}\`)`, inline: true },
                                { name: 'Software', value: `${egg.name} (${mcVer})`, inline: true },
                                { name: 'Resources', value: `${ramMb} MiB RAM / ${diskMb} MiB Disk`, inline: true },
                                { name: 'Duration', value: days > 0 ? `${days} Days` : 'Lifetime', inline: true },
                            ],
                        },
                    ],
                }),
                discordMentionId
                    ? this.sendDM(token, discordMentionId, {
                          embeds: [
                              {
                                  title: 'Your Astro Cloud Server is Ready!',
                                  color: 0x3b82f6,
                                  description: `Server **${name}** has been deployed for you!\nRegister/Login at: ${publicUrl}/auth/register\nUse \`${prefix}${cmds.manage} ${name}\` to control it.`,
                              },
                          ],
                      })
                    : Promise.resolve(),
            ]);
            return;
        }

        if (cmd === cmds.suspend || cmd === cmds.unsuspend) {
            if (!isAdmin) return;
            const target = args[0];
            const extraDays = Number(args[1] || 30);
            const srv = await db.queryOne<any>('SELECT * FROM servers WHERE LOWER(name) = ? OR LOWER(uuidShort) = ? LIMIT 1', [
                (target || '').toLowerCase(),
                (target || '').toLowerCase(),
            ]);
            if (!srv) return;
            if (cmd === cmds.suspend) {
                await processManager.stopServer(srv.id, true);
                await db.execute("UPDATE servers SET status = 'suspended' WHERE id = ?", [srv.id]);
                await this.sendChannel(token, channelId, { content: `Suspended **${srv.name}** (data preserved).` });
            } else {
                const nextExp = new Date(Date.now() + extraDays * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
                await db.execute('UPDATE servers SET status = NULL, expires_at = ?, expiry_warned_at = NULL WHERE id = ?', [nextExp, srv.id]);
                await this.sendChannel(token, channelId, { content: `Unsuspended **${srv.name}** for ${extraDays} days!` });
            }
            return;
        }

        if (cmd === cmds.dm_everyone || cmd === 'dm-everyone' || cmd === 'dmeveryone') {
            if (!isAdmin) return;
            const text = args.join(' ').trim();
            if (!text || !msg.guild_id) {
                await this.sendChannel(token, channelId, { content: `Usage (in server): \`${prefix}dm-everyone <message>\`` });
                return;
            }
            const mRes = await fetch(`https://discord.com/api/v10/guilds/${msg.guild_id}/members?limit=1000`, {
                headers: { Authorization: `Bot ${token}` },
            });
            const members: any[] = mRes.ok ? ((await mRes.json()) as any[]) : [];
            const recipientIds = members.length > 0
                ? members.filter((m) => !m.user?.bot && m.user?.id).map((m) => String(m.user.id))
                : (await db.query<{ owner_discord_id: string }>('SELECT DISTINCT owner_discord_id FROM servers WHERE owner_discord_id IS NOT NULL')).map((o) => String(o.owner_discord_id));

            await this.sendChannel(token, channelId, {
                content: `Sending DM to **${recipientIds.length}** members in fast parallel batches...`,
            });

            let sent = 0;
            const BATCH = 15;
            for (let i = 0; i < recipientIds.length; i += BATCH) {
                const slice = recipientIds.slice(i, i + BATCH);
                const results = await Promise.allSettled(
                    slice.map((uid) =>
                        this.sendDM(token, uid, {
                            embeds: [{ title: `Announcement from ${botRow.name}`, color: 0x8b5cf6, description: text }],
                        })
                    )
                );
                for (const r of results) {
                    if (r.status === 'fulfilled' && r.value) sent += 1;
                }
            }
            await this.sendChannel(token, channelId, {
                content: members.length > 0
                    ? `Done! Delivered DM to **${sent}/${recipientIds.length}** server members.`
                    : `Sent DM to **${sent}** server owners. *(Tip: Enable **Server Members Intent** in Discord Developer Portal -> Bot to DM all guild members.)*`,
            });
            return;
        }

        if (cmd === cmds.announce) {
            if (!isAdmin) return;
            const text = args.join(' ').trim();
            if (!text) return;
            const targets = await db.query<any>('SELECT DISTINCT owner_discord_id FROM servers WHERE owner_discord_id IS NOT NULL');
            let sent = 0;
            for (const t of targets) {
                await this.sendDM(token, t.owner_discord_id, {
                    embeds: [{ title: `Announcement from ${botRow.name}`, color: 0xf59e0b, description: text }],
                });
                sent++;
            }
            await this.sendChannel(token, channelId, { content: `Announcement DM sent to ${sent} server owner(s).` });
        }
    }

    private async updatePresence(ws: WebSocket): Promise<void> {
        if (ws.readyState !== WebSocket.OPEN) return;
        const rows = await db.query<any>('SELECT uuid, status FROM servers');
        const total = rows.length;
        const running = rows.filter((r) => processManager.getState(r.uuid) === 'running').length;
        ws.send(
            JSON.stringify({
                op: 3,
                d: {
                    since: null,
                    activities: [{ name: `${total} Servers | ${running} Running`, type: 0 }],
                    status: 'online',
                    afk: false,
                },
            })
        );
    }

    async startBot(botId: number): Promise<void> {
        await this.stopBot(botId);
        const row = await db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [botId]);
        if (!row || !row.token) throw new Error('Bot not found or missing token');

        const state: RunningBot = { id: botId, ws: null, heartbeatTimer: null, presenceTimer: null, seq: null, status: 'connecting' };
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
                        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: state.seq }));
                    }, interval);

                    ws.send(
                        JSON.stringify({
                            op: 2,
                            d: {
                                token: row.token,
                                intents: 37379, // GUILDS | GUILD_MEMBERS | GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT
                                properties: { os: 'linux', browser: 'astro-cloud', device: 'astro-cloud' },
                            },
                        })
                    );
                } else if (payload.t === 'READY') {
                    state.status = 'online';
                    state.username = payload.d?.user?.username || row.name;
                    void db.execute("UPDATE discord_bots SET status = 'online' WHERE id = ?", [botId]);
                    void this.updatePresence(ws);
                    void this.registerSlashCommands(row, payload.d?.application?.id);
                    if (state.presenceTimer) clearInterval(state.presenceTimer);
                    state.presenceTimer = setInterval(() => void this.updatePresence(ws), 30_000);
                    logger.info('Discord bot connected', { botId, username: state.username });
                } else if (payload.t === 'MESSAGE_CREATE') {
                    void db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [botId]).then((latest) => {
                        if (latest) void this.handleCommand(latest, payload.d);
                    });
                } else if (payload.t === 'INTERACTION_CREATE') {
                    // Respond immediately using cached row so Discord's 3s interaction deadline never expires
                    void this.handleInteraction(row, payload.d);
                }
            } catch {
                // ignore
            }
        });

        ws.on('close', (code, reason) => {
            if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
            if (state.presenceTimer) clearInterval(state.presenceTimer);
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
            if (state.presenceTimer) clearInterval(state.presenceTimer);
            try { state.ws?.close(); } catch {}
            this.bots.delete(botId);
        }
        await db.execute("UPDATE discord_bots SET status = 'offline' WHERE id = ?", [botId]).catch(() => {});
    }

    private async checkExpirations(): Promise<void> {
        try {
            const rows = await db.query<any>("SELECT * FROM servers WHERE expires_at IS NOT NULL AND (status IS NULL OR status != 'suspended')");
            const firstBot = await db.queryOne<any>("SELECT * FROM discord_bots WHERE status = 'online' LIMIT 1");
            const now = Date.now();

            for (const s of rows) {
                const expMs = new Date(s.expires_at.includes('T') ? s.expires_at : s.expires_at.replace(' ', 'T') + 'Z').getTime();
                const msLeft = expMs - now;
                if (msLeft <= 0) {
                    await processManager.stopServer(s.id, true).catch(() => {});
                    await db.execute("UPDATE servers SET status = 'suspended' WHERE id = ?", [s.id]);
                    if (firstBot?.token && s.owner_discord_id) {
                        await this.sendDM(firstBot.token, s.owner_discord_id, {
                            embeds: [{ title: 'Server Suspended (Expired)', color: 0xef4444, description: `Your server **${s.name}** expired and was suspended (all data is safe). Contact Admin to renew.` }],
                        });
                    }
                } else if (msLeft <= 3 * 86_400_000 && !s.expiry_warned_at) {
                    const days = Math.ceil(msLeft / 86_400_000);
                    await db.execute('UPDATE servers SET expiry_warned_at = CURRENT_TIMESTAMP WHERE id = ?', [s.id]);
                    try {
                        processManager.sendCommand(s.uuid, `say [Astro Cloud] Warning: Server expires in ${days} day(s)!`);
                    } catch {
                        // offline
                    }
                    if (firstBot?.token && s.owner_discord_id) {
                        await this.sendDM(firstBot.token, s.owner_discord_id, {
                            embeds: [{ title: 'Server Expiry Warning', color: 0xf59e0b, description: `Your server **${s.name}** will expire in **${days} day(s)**.` }],
                        });
                    }
                }
            }
        } catch {
            // ignore
        }
    }

    async bootAllSavedBots(): Promise<void> {
        if (!this.expiryTimer) {
            this.expiryTimer = setInterval(() => void this.checkExpirations(), 60_000);
        }
        try {
            const rows = await db.query<any>("SELECT id FROM discord_bots WHERE status = 'online'");
            for (const r of rows) {
                void this.startBot(r.id).catch(() => {});
            }
        } catch {
            // ignore
        }
    }
}

export const botManager = new DiscordBotManager();
