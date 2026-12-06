import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { config } from '../config/index';
import { db } from '../database/connection';
import { callRemoteNode, getNodeForServer, isRemoteNode } from '../nodes/nodeBridge';
import { invalidateMcRouterCache } from '../network/mcSubdomainRouter';
import { checkServerIdentityAvailable, formatSubdomainFqdn, getRoutingSettings, syncCloudflareSrvRecord } from '../network/subdomains';
import { processManager } from '../processes/ServerProcessManager';
import { getPanelBrand, parseHexColor } from '../utils/branding';
import { decryptSecret } from '../utils/crypto';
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
    edit_brand?: string;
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
    edit_brand: 'editbrand',
};

interface RunningBot {
    id: number;
    ws: WebSocket | null;
    heartbeatTimer: NodeJS.Timeout | null;
    presenceTimer: NodeJS.Timeout | null;
    reconnectTimer?: NodeJS.Timeout | null;
    reconnectAttempt?: number;
    manualStop?: boolean;
    seq: number | null;
    status: 'online' | 'connecting' | 'offline' | 'error';
    username?: string;
    lastError?: string;
}

class DiscordBotManager {
    private bots = new Map<number, RunningBot>();
    private botRowCache = new Map<number, { row: any; at: number }>();
    private dmChannels = new Map<string, string>();
    private dmCooldownUntil = new Map<string, number>();
    private expiryTimer: NodeJS.Timeout | null = null;

    invalidateBotCache(id: number): void {
        this.botRowCache.delete(id);
    }

    invalidateAllBotCaches(): void {
        this.botRowCache.clear();
    }

    private async getBotBrand(botRow?: any): Promise<{
        brandName: string;
        embedColor: number;
        embedFooter: string;
        panelUrl: string;
    }> {
        const panel = await getPanelBrand();
        const customBrand = String(botRow?.brand_name || '').trim();
        const brandName = customBrand || panel.name;
        const embedColor = parseHexColor(botRow?.embed_color, 0x10b981);
        const embedFooter = String(botRow?.embed_footer || '').trim() || `${brandName} • Live Server Manager`;
        const perBotUrl = String(botRow?.panel_url || '').trim();
        const panelUrl = perBotUrl || panel.botPanelUrl || config.appUrl;
        return { brandName, embedColor, embedFooter, panelUrl };
    }

    private async getFreshBotRow(botId: number): Promise<any | null> {
        const cached = this.botRowCache.get(botId);
        if (cached && Date.now() - cached.at < 10_000) {
            return cached.row;
        }
        const row = await db.queryOne<any>('SELECT * FROM discord_bots WHERE id = ?', [botId]);
        if (!row) return null;
        const hydrated = { ...row, token: decryptSecret(row.token) };
        this.botRowCache.set(botId, { row: hydrated, at: Date.now() });
        return hydrated;
    }

    private async triggerServerPower(serverId: number, signal: 'start' | 'stop' | 'restart' | 'kill'): Promise<void> {
        const srv = await db.queryOne<any>(
            `SELECT s.*, e.software_type, a.port AS primary_port
             FROM servers s
             JOIN eggs e ON e.id = s.egg_id
             LEFT JOIN allocations a ON a.id = s.allocation_id
             WHERE s.id = ?`,
            [serverId]
        );
        if (!srv) return;
        const node = await getNodeForServer(srv.node_id);
        if (isRemoteNode(node)) {
            await callRemoteNode(node!, 'POST', `/agent/servers/${srv.uuid}/power`, {
                action: signal,
                serverMeta: {
                    software: srv.software_type || 'paper',
                    mcVersion: 'latest',
                    jarFile: 'server.jar',
                    port: Number(srv.primary_port || 25565),
                    name: srv.name,
                    memory: Number(srv.memory || 0),
                    startup: srv.startup,
                },
            });
            return;
        }
        await processManager.handlePowerAction(srv.id, signal);
    }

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

    private async sendChannel(token: string, channelId: string, body: Record<string, unknown>): Promise<string | null> {
        try {
            const res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
                method: 'POST',
                headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) return null;
            const data = (await res.json().catch(() => ({}))) as { id?: string };
            return data.id || null;
        } catch {
            return null;
        }
    }

    private async editChannelMessage(token: string, channelId: string, messageId: string, body: Record<string, unknown>): Promise<void> {
        await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`, {
            method: 'PATCH',
            headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
        }).catch(() => {});
    }

    private async waitForCooldown(bucketKey: string): Promise<void> {
        const until = this.dmCooldownUntil.get(bucketKey) || 0;
        const waitMs = until - Date.now();
        if (waitMs > 0) {
            await new Promise((r) => setTimeout(r, Math.min(waitMs, 30_000)));
        }
    }

    private async sendDM(
        token: string,
        discordUserId: string,
        body: Record<string, unknown>,
        attempt = 0
    ): Promise<boolean> {
        if (attempt >= 3) return false;
        const tokenHash = crypto.createHash('sha1').update(token).digest('hex').slice(0, 10);
        const cacheKey = `${tokenHash}:${discordUserId}`;
        try {
            let chId = this.dmChannels.get(cacheKey);
            if (!chId) {
                await this.waitForCooldown(`dm-open:${tokenHash}`);
                const chRes = await fetch('https://discord.com/api/v10/users/@me/channels', {
                    method: 'POST',
                    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ recipient_id: discordUserId }),
                    signal: AbortSignal.timeout(10_000),
                });
                if (chRes.status === 429) {
                    const rl = (await chRes.json().catch(() => ({}))) as { retry_after?: number };
                    const waitMs = Math.ceil(((rl.retry_after || 1.2) + 0.15) * 1000);
                    this.dmCooldownUntil.set(`dm-open:${tokenHash}`, Date.now() + waitMs);
                    await new Promise((r) => setTimeout(r, Math.min(waitMs, 25_000)));
                    return this.sendDM(token, discordUserId, body, attempt + 1);
                }
                if (!chRes.ok) return false;
                const ch = (await chRes.json()) as { id?: string };
                if (!ch.id) return false;
                chId = ch.id;
                if (this.dmChannels.size > 10_000) this.dmChannels.clear();
                this.dmChannels.set(cacheKey, chId);
            }

            await this.waitForCooldown(`dm-send:${tokenHash}`);
            const mRes = await fetch(`https://discord.com/api/v10/channels/${chId}/messages`, {
                method: 'POST',
                headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(10_000),
            });
            if (mRes.status === 429) {
                const rl = (await mRes.json().catch(() => ({}))) as { retry_after?: number };
                const waitMs = Math.ceil(((rl.retry_after || 1.2) + 0.15) * 1000);
                this.dmCooldownUntil.set(`dm-send:${tokenHash}`, Date.now() + waitMs);
                await new Promise((r) => setTimeout(r, Math.min(waitMs, 25_000)));
                return this.sendDM(token, discordUserId, body, attempt + 1);
            }
            // User closed DMs (50007) or blocked bot -> don't retry
            return mRes.ok;
        } catch {
            return false;
        }
    }

    private async buildManagePayload(srv: any, botRow?: any) {
        const brand = await this.getBotBrand(botRow);
        let st: string = processManager.getState(srv.uuid);
        const node = await getNodeForServer(srv.node_id);
        if (isRemoteNode(node)) {
            try {
                // Keep strictly below Discord's 3-second interaction acknowledgment deadline!
                const r = await callRemoteNode<any>(node!, 'GET', `/agent/servers/${srv.uuid}/resources`, undefined, { timeoutMs: 1800 });
                if (r?.state) st = r.state;
            } catch {
                // keep fallback state
            }
        }
        const routing = await getRoutingSettings().catch(() => ({ baseDomain: '', routerEnabled: false, routerPort: 25565 }));
        const subFqdn = formatSubdomainFqdn(srv.subdomain, routing.baseDomain);
        const hostIp = srv.ip && srv.ip !== '0.0.0.0' ? srv.ip : (srv.node_fqdn || '127.0.0.1');
        const ip = srv.custom_domain || subFqdn || srv.cf_tunnel_hostname || `${hostIp}:${srv.port || 25565}`;
        let expText = 'Lifetime (No Expiry)';
        if (srv.expires_at) {
            const rawExp = srv.expires_at instanceof Date ? srv.expires_at.toISOString() : String(srv.expires_at);
            const msLeft = new Date(rawExp.includes('T') ? rawExp : rawExp.replace(' ', 'T') + 'Z').getTime() - Date.now();
            const daysLeft = Math.max(0, Math.ceil(msLeft / 86_400_000));
            expText = `${rawExp.slice(0, 19).replace('T', ' ')} (${daysLeft} days left)`;
        }
        const color = st === 'running' ? brand.embedColor : srv.status === 'suspended' ? 0xef4444 : 0xf59e0b;

        return {
            embeds: [
                {
                    title: `${brand.brandName} — ${srv.name}`,
                    color,
                    description: `Managing instance \`${srv.uuidShort}\` on **${srv.node_name || 'Local Node'}**`,
                    fields: [
                        { name: 'Status', value: srv.status === 'suspended' ? 'SUSPENDED' : st.toUpperCase(), inline: true },
                        { name: 'Software', value: `${srv.egg_name || 'Paper'}`, inline: true },
                        { name: 'Public IP', value: `\`${ip}\``, inline: false },
                        { name: 'Allocated Resources', value: `RAM: ${srv.memory || 'Unlimited'} MiB | Disk: ${srv.disk || 'Unlimited'} MiB`, inline: false },
                        { name: 'Expiration', value: expText, inline: false },
                    ],
                    footer: { text: brand.embedFooter },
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
        const brand = await this.getBotBrand(botRow);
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
            { name: sanitize(cmds.servers, 'servers'), description: `List ${brand.brandName} servers` },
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
            { name: sanitize(cmds.help, 'help'), description: `Show ${brand.brandName} bot commands` },
            { name: 'panel', description: `Get the ${brand.brandName} Panel link` },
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
            `SELECT s.*, a.ip, a.port, n.name AS node_name, n.fqdn AS node_fqdn, e.name AS egg_name
             FROM servers s
             LEFT JOIN allocations a ON a.id = s.allocation_id
             LEFT JOIN nodes n ON n.id = s.node_id
             LEFT JOIN eggs e ON e.id = s.egg_id
             WHERE s.id = ?`,
            [serverId]
        );
        if (!srv) return;

        // Authorization check: only Bot Admins or the server's linked Discord owner may click ac:power/refresh!
        const actorId = String(interaction.member?.user?.id || interaction.user?.id || '');
        const isActorAdmin = this.isBotAdmin(botRow, actorId);
        const isOwner = Boolean(srv.owner_discord_id && String(srv.owner_discord_id) === actorId);
        if (!isActorAdmin && !isOwner) {
            await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 4,
                    data: { content: 'Access denied: only the server owner or a Bot Admin can control this server.', flags: 64 },
                }),
            }).catch(() => {});
            return;
        }

        if (kind === 'power') {
            if (!['start', 'stop', 'restart', 'kill'].includes(signal)) return;
            if (srv.status === 'suspended') {
                await fetch(`https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: 4, data: { content: 'Server is SUSPENDED.', flags: 64 } }),
                }).catch(() => {});
                return;
            }
            await this.triggerServerPower(srv.id, signal).catch(() => {});
        }

        const updated = await this.buildManagePayload(srv, botRow);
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
        const brand = await this.getBotBrand(botRow);

        if (cmd === cmds.help) {
            await this.sendChannel(token, channelId, {
                embeds: [
                    {
                        title: `${brand.brandName} — ${botRow.name}`,
                        color: brand.embedColor,
                        description: `Prefix: \`${prefix}\` | Use \`${prefix}${cmds.manage}\` to control servers.`,
                        fields: [
                            { name: 'User Commands', value: `\`${prefix}${cmds.servers}\` (or \`${prefix}list\`) • \`${prefix}${cmds.info} <name>\` • \`${prefix}${cmds.manage} <name>\` • \`${prefix}${cmds.panel}\``, inline: false },
                            { name: 'Admin Commands', value: `\`${prefix}${cmds.create} [@user]\` (Interactive Wizard)\n\`${prefix}${cmds.suspend} <name>\` • \`${prefix}${cmds.unsuspend} <name> [days]\`\n\`${prefix}${cmds.admin_add} @user\` • \`${prefix}${cmds.announce} <msg>\` • \`${prefix}dm-everyone <msg>\`\n\`${prefix}${cmds.edit_panel_link} <url>\` • \`${prefix}${cmds.edit_brand} <Hosting Name>\``, inline: false },
                            { name: 'Slash Commands', value: `\`/${cmds.create}\` • \`/${cmds.manage}\` • \`/${cmds.servers}\` • \`/panel\` • \`/${cmds.help}\``, inline: false },
                        ],
                        footer: { text: brand.embedFooter },
                    },
                ],
            });
            return;
        }

        if (cmd === cmds.panel) {
            const customRow = await db.queryOne<{ value: string }>("SELECT value FROM settings WHERE `key` = 'settings:bot:panel_message' LIMIT 1").catch(() => null);
            const publicUrl = botRow.panel_url?.trim() || (await this.getPublicAppUrl());
            const desc = botRow.panel_url?.trim()
                ? `${botRow.panel_url.trim()}`
                : customRow?.value?.trim()
                ? customRow.value.trim()
                : `Open Panel: ${publicUrl}\nRegister: ${publicUrl}/auth/register`;
            await this.sendChannel(token, channelId, {
                embeds: [
                    {
                        title: `${brand.brandName} Panel`,
                        color: brand.embedColor,
                        description: desc,
                        footer: { text: brand.embedFooter },
                    },
                ],
            });
            return;
        }

        if (cmd === cmds.edit_brand) {
            if (!isAdmin) return;
            const newBrand = args.join(' ').trim().slice(0, 80);
            if (!newBrand) {
                await this.sendChannel(token, channelId, {
                    content: `Usage: \`${prefix}${cmds.edit_brand} <New Hosting Name>\` (e.g. \`${prefix}${cmds.edit_brand} TradeHost MC\`) or \`reset\` to use Panel Name.`,
                });
                return;
            }
            const nextVal = newBrand.toLowerCase() === 'reset' ? null : newBrand;
            await db.execute('UPDATE discord_bots SET brand_name = ? WHERE id = ?', [nextVal, botRow.id]);
            this.invalidateBotCache(botRow.id);
            const refreshed = await this.getBotBrand({ ...botRow, brand_name: nextVal });
            await this.sendChannel(token, channelId, {
                embeds: [
                    {
                        title: `${refreshed.brandName} — Brand Updated`,
                        color: refreshed.embedColor,
                        description: nextVal
                            ? `Bot brand name changed to **${refreshed.brandName}**! All embeds, \`${prefix}${cmds.panel}\`, and footers now use this name.`
                            : `Bot brand reset to match Panel Name (**${refreshed.brandName}**).`,
                        footer: { text: refreshed.embedFooter },
                    },
                ],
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
            // Update per-bot panel_url if it's a single URL, and also update global panel_message fallback
            if (/^https?:\/\/\S+$/i.test(newMsg)) {
                await db.execute('UPDATE discord_bots SET panel_url = ? WHERE id = ?', [newMsg.slice(0, 255), botRow.id]);
                this.invalidateBotCache(botRow.id);
            }
            const existingSetting = await db.queryOne<{ id: number }>(
                "SELECT id FROM settings WHERE `key` = 'settings:bot:panel_message'"
            );
            if (existingSetting) {
                await db.execute("UPDATE settings SET value = ? WHERE `key` = 'settings:bot:panel_message'", [newMsg]);
            } else {
                await db.execute("INSERT INTO settings (`key`, value) VALUES ('settings:bot:panel_message', ?)", [newMsg]);
            }
            await this.sendChannel(token, channelId, {
                embeds: [{ title: `${brand.brandName} — Panel Link Updated`, color: brand.embedColor, description: `Updated \`${prefix}${cmds.panel}\` message to:\n${newMsg}`, footer: { text: brand.embedFooter } }],
            });
            return;
        }

        if (cmd === cmds.admin_add) {
            // Security fix: NEVER allow unauthenticated takeover when primary_admin_id is empty!
            if (!botRow.primary_admin_id) {
                await this.sendChannel(token, channelId, {
                    content: `Security Lock: Set the **Primary Admin Discord ID** inside ${brand.brandName} Panel -> Admin -> Discord Bots first before adding bot admins.`,
                });
                return;
            }
            if (!isAdmin) {
                await this.sendChannel(token, channelId, { content: 'Only the Primary Bot Admin can add admins.' });
                return;
            }
            const mention = (args[0] || '').replace(/[<@!>]/g, '');
            if (!mention || !/^\d{15,25}$/.test(mention)) {
                await this.sendChannel(token, channelId, { content: `Usage: \`${prefix}${cmds.admin_add} @user\`` });
                return;
            }
            const list: string[] = JSON.parse(botRow.admin_ids || '[]');
            if (!list.includes(mention)) list.push(mention);
            await db.execute('UPDATE discord_bots SET admin_ids = ? WHERE id = ?', [JSON.stringify(list), botRow.id]);
            this.invalidateBotCache(botRow.id);
            await this.sendChannel(token, channelId, {
                embeds: [{ title: 'Admin Added', color: brand.embedColor, description: `<@${mention}> is now a Bot Admin!`, footer: { text: brand.embedFooter } }],
            });
            return;
        }

        if (cmd === cmds.servers) {
            if (!perms.includes('list_servers')) return;
            const routing = await getRoutingSettings().catch(() => ({ baseDomain: '' }));
            const rows = isAdmin
                ? await db.query<any>(
                      `SELECT s.name, s.uuidShort, s.status, s.subdomain, s.custom_domain, s.cf_tunnel_hostname, a.ip, a.port
                       FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id ORDER BY s.id DESC LIMIT 20`
                  )
                : await db.query<any>(
                      `SELECT s.name, s.uuidShort, s.status, s.subdomain, s.custom_domain, s.cf_tunnel_hostname, a.ip, a.port
                       FROM servers s LEFT JOIN allocations a ON a.id = s.allocation_id
                       WHERE s.owner_discord_id = ? ORDER BY s.id DESC LIMIT 20`,
                      [authorId]
                  );
            const desc = rows.length
                ? rows
                      .map((r) => {
                          const addr = r.custom_domain || formatSubdomainFqdn(r.subdomain, routing.baseDomain) || r.cf_tunnel_hostname || `${r.ip}:${r.port}`;
                          return `• **${r.name}** (\`${r.uuidShort}\`) — \`${addr}\` ${r.status === 'suspended' ? '[SUSPENDED]' : ''}`;
                      })
                      .join('\n')
                : 'No servers found for your account.';
            await this.sendChannel(token, channelId, {
                embeds: [{ title: isAdmin ? `${brand.brandName} Servers (All)` : `Your ${brand.brandName} Servers`, color: brand.embedColor, description: desc, footer: { text: brand.embedFooter } }],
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
            if (!isAdmin && (!srv.owner_discord_id || String(srv.owner_discord_id) !== String(authorId))) {
                await this.sendChannel(token, channelId, { content: 'Access denied: you can only manage servers assigned to your Discord account.' });
                return;
            }
            await this.sendChannel(token, channelId, await this.buildManagePayload(srv, botRow));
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
            const srv = await db.queryOne<any>(
                'SELECT id, name, status, owner_discord_id FROM servers WHERE LOWER(name) = ? OR LOWER(uuidShort) = ? LIMIT 1',
                [target.toLowerCase(), target.toLowerCase()]
            );
            if (!srv) {
                await this.sendChannel(token, channelId, { content: 'Server not found.' });
                return;
            }
            if (!isAdmin && (!srv.owner_discord_id || String(srv.owner_discord_id) !== String(authorId))) {
                await this.sendChannel(token, channelId, { content: 'Access denied: only the server owner or a Bot Admin can run power actions.' });
                return;
            }
            if (srv.status === 'suspended') {
                await this.sendChannel(token, channelId, { content: `**${srv.name}** is suspended.` });
                return;
            }
            await this.triggerServerPower(srv.id, signal);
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
            const idCheck = await checkServerIdentityAvailable({ name });
            if (!idCheck.ok) {
                const hint = idCheck.suggestion ? ` Try \`${idCheck.suggestion}\` instead.` : '';
                await this.sendChannel(token, channelId, {
                    content: `❌ **Name / Subdomain already taken:** ${idCheck.message || 'Please choose a different server name.'}${hint}`,
                });
                return;
            }
            const realNodeId = Number(alloc.node_id || 1);
            const egg =
                (await db.queryOne<any>('SELECT * FROM eggs WHERE LOWER(software_type) = ?', [sw])) ||
                (await db.queryOne<any>('SELECT * FROM eggs ORDER BY id ASC LIMIT 1'));
            const uuid = crypto.randomUUID();
            const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ') : null;

            const ins = await db.execute(
                `INSERT INTO servers (uuid, uuidShort, node_id, name, subdomain, description, status, skip_scripts, owner_id, memory, swap, disk, io, cpu, oom_disabled, allocation_id, nest_id, egg_id, startup, image, allocation_limit, database_limit, backup_limit, installed_at, expires_at, owner_discord_id)
                 VALUES (?, ?, ?, ?, ?, 'Deployed via Discord Bot', 'installing', 0, ?, ?, 0, ?, 500, 0, 0, ?, ?, ?, ?, 'java:auto', 2, 0, 5, CURRENT_TIMESTAMP, ?, ?)`,
                [uuid, uuid.split('-')[0], realNodeId, name, idCheck.label, owner.id, ramMb, diskMb, alloc.id, egg.nest_id, egg.id, egg.startup, expiresAt, discordMentionId]
            );
            invalidateMcRouterCache();
            void syncCloudflareSrvRecord({ serverId: ins.insertId, label: idCheck.label, port: Number(alloc.port || 25565) }).catch(() => {});
            const claim = await db.execute('UPDATE allocations SET server_id = ? WHERE id = ? AND server_id IS NULL', [
                ins.insertId,
                alloc.id,
            ]);
            if (claim.affectedRows === 0) {
                await db.execute('DELETE FROM servers WHERE id = ?', [ins.insertId]);
                await this.sendChannel(token, channelId, { content: 'Port was claimed simultaneously by another server. Please retry.' });
                return;
            }
            const eggVars = await db.query<any>('SELECT * FROM egg_variables WHERE egg_id = ?', [egg.id]);
            for (const ev of eggVars) {
                await db.execute('INSERT INTO server_variables (server_id, variable_id, variable_value) VALUES (?, ?, ?)', [
                    ins.insertId,
                    ev.id,
                    ev.env_variable === 'MINECRAFT_VERSION' ? mcVer : ev.default_value,
                ]);
            }
            const targetNode = await getNodeForServer(realNodeId);
            if (isRemoteNode(targetNode)) {
                await db.execute('UPDATE servers SET status = NULL WHERE id = ?', [ins.insertId]);
                callRemoteNode(targetNode!, 'POST', `/agent/servers/${uuid}/software`, {
                    software: egg.software_type || sw,
                    mcVersion: mcVer,
                    jarFile: 'server.jar',
                    port: alloc.port,
                    name,
                })
                    .then(async () => {
                        if (autoStart) await this.triggerServerPower(ins.insertId, 'start').catch(() => {});
                    })
                    .catch(() => {});
            } else {
                fs.mkdirSync(path.join(config.paths.serversDir, uuid), { recursive: true });
                processManager
                    .installServer(ins.insertId)
                    .then(async () => {
                        if (autoStart) await processManager.startServer(ins.insertId).catch(() => {});
                    })
                    .catch(() => {});
            }

            const publicUrl = discordMentionId ? await this.getPublicAppUrl() : '';
            await Promise.allSettled([
                this.sendChannel(token, channelId, {
                    embeds: [
                        {
                            title: 'Minecraft Server Created!',
                            color: 0x10b981,
                            fields: [
                                { name: 'Server', value: `${name} (\`${uuid.split('-')[0]}\`)`, inline: true },
                                ...(idCheck.fqdn ? [{ name: 'Subdomain', value: `\`${idCheck.fqdn}\``, inline: true }] : []),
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
                                  title: `Your ${brand.brandName} Server is Ready!`,
                                  color: brand.embedColor,
                                  description: `Server **${name}** has been deployed for you!\nRegister/Login at: ${brand.panelUrl}/auth/register\nUse \`${prefix}${cmds.manage} ${name}\` to control it.`,
                                  footer: { text: brand.embedFooter },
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
                await this.triggerServerPower(srv.id, 'kill').catch(() => {});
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

            const statusMsgId = await this.sendChannel(token, channelId, {
                embeds: [
                    {
                        title: `Sending Broadcast DM (0/${recipientIds.length})`,
                        color: 0x10b981,
                        description: `Using rate-limit-safe concurrent workers (5x) so Discord does not throttle the bot...`,
                    },
                ],
            });

            // Rate-limit-safe concurrent worker pool (prevents 15x simultaneous 429 retry storms!)
            let sent = 0;
            let processed = 0;
            let failed = 0;
            let cursor = 0;
            const startedMs = Date.now();
            const CONCURRENCY = 5;

            const worker = async () => {
                while (cursor < recipientIds.length) {
                    const idx = cursor++;
                    const uid = recipientIds[idx];
                    const ok = await this.sendDM(token, uid, {
                        embeds: [{ title: `Announcement from ${botRow.name}`, color: 0x10b981, description: text }],
                    });
                    if (ok) sent += 1;
                    else failed += 1;
                    processed += 1;
                    if (statusMsgId && processed % 15 === 0 && processed < recipientIds.length) {
                        const sec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
                        void this.editChannelMessage(token, channelId, statusMsgId, {
                            embeds: [
                                {
                                    title: `Sending Broadcast DM (${processed}/${recipientIds.length})`,
                                    color: 0x22d3ee,
                                    description: `Delivered: **${sent}** • Skipped/Closed DMs: **${failed}** • Elapsed: **${sec}s**`,
                                },
                            ],
                        });
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, recipientIds.length)) }, () => worker()));
            const totalSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
            const summaryEmbed = {
                embeds: [
                    {
                        title: 'Broadcast DM Complete',
                        color: 0x10b981,
                        description:
                            members.length > 0
                                ? `Delivered to **${sent}/${recipientIds.length}** members (**${failed}** closed DMs/skipped) in **${totalSec}s**.`
                                : `Delivered to **${sent}** linked server owners in **${totalSec}s**.\n*(Enable **Server Members Intent** in Discord Developer Portal -> Bot to fetch all guild members.)*`,
                    },
                ],
            };
            if (statusMsgId) {
                await this.editChannelMessage(token, channelId, statusMsgId, summaryEmbed);
            } else {
                await this.sendChannel(token, channelId, summaryEmbed);
            }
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

    private async updatePresence(ws: WebSocket, botId?: number): Promise<void> {
        if (ws.readyState !== WebSocket.OPEN) return;
        const rows = await db.query<any>('SELECT uuid, status FROM servers');
        const total = rows.length;
        const running = rows.filter((r) => processManager.getState(r.uuid) === 'running').length;
        const latest = botId ? await this.getFreshBotRow(botId) : null;
        const brand = await this.getBotBrand(latest);
        ws.send(
            JSON.stringify({
                op: 3,
                d: {
                    since: null,
                    activities: [{ name: `${brand.brandName} | ${running}/${total} Online`, type: 0 }],
                    status: 'online',
                    afk: false,
                },
            })
        );
    }

    async startBot(botId: number): Promise<void> {
        await this.stopBot(botId);
        this.invalidateBotCache(botId);
        const row = await this.getFreshBotRow(botId);
        if (!row || !row.token) throw new Error('Bot not found or missing token');

        const state: RunningBot = {
            id: botId,
            ws: null,
            heartbeatTimer: null,
            presenceTimer: null,
            reconnectTimer: null,
            reconnectAttempt: 0,
            manualStop: false,
            seq: null,
            status: 'connecting',
        };
        this.bots.set(botId, state);
        await db.execute("UPDATE discord_bots SET status = 'connecting' WHERE id = ?", [botId]);

        const connectGateway = () => {
            if (state.manualStop) return;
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
                    } else if (payload.op === 7 || payload.op === 9) {
                        try { ws.close(4000, 'Reconnect requested'); } catch {}
                    } else if (payload.t === 'READY') {
                        state.reconnectAttempt = 0;
                        state.status = 'online';
                        state.lastError = undefined;
                        state.username = payload.d?.user?.username || row.name;
                        void db.execute("UPDATE discord_bots SET status = 'online' WHERE id = ?", [botId]).catch(() => {});
                        void this.updatePresence(ws, botId).catch(() => {});
                        void this.registerSlashCommands(row, payload.d?.application?.id).catch(() => {});
                        if (state.presenceTimer) clearInterval(state.presenceTimer);
                        state.presenceTimer = setInterval(() => void this.updatePresence(ws, botId).catch(() => {}), 30_000);
                        logger.info('Discord bot connected', { botId, username: state.username });
                    } else if (payload.t === 'MESSAGE_CREATE') {
                        // Fast-skip bot chatter & empty messages BEFORE hitting the database!
                        const msgData = payload.d;
                        if (!msgData || msgData.author?.bot || typeof msgData.content !== 'string' || !msgData.content.trim()) {
                            return;
                        }
                        void this.getFreshBotRow(botId)
                            .then((latest) => (latest ? this.handleCommand(latest, msgData) : undefined))
                            .catch(() => {});
                    } else if (payload.t === 'INTERACTION_CREATE') {
                        void this.getFreshBotRow(botId)
                            .then((latest) => (latest ? this.handleInteraction(latest, payload.d) : undefined))
                            .catch(() => {});
                    }
                } catch {
                    // ignore
                }
            });

            ws.on('close', (code, reason) => {
                if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
                if (state.presenceTimer) clearInterval(state.presenceTimer);
                const reasonText = reason?.toString() || '';
                if (state.manualStop) {
                    state.status = 'offline';
                    void db.execute("UPDATE discord_bots SET status = 'offline' WHERE id = ?", [botId]).catch(() => {});
                    return;
                }
                if (code === 4004) {
                    state.status = 'error';
                    state.lastError = 'Invalid Bot Token (use Bot -> Reset Token, not Client Secret).';
                    void db.execute("UPDATE discord_bots SET status = 'error' WHERE id = ?", [botId]).catch(() => {});
                    return;
                }
                if (code === 4014) {
                    state.status = 'error';
                    state.lastError = 'Enable MESSAGE CONTENT INTENT & SERVER MEMBERS INTENT in Discord Developer Portal -> Bot!';
                    void db.execute("UPDATE discord_bots SET status = 'error' WHERE id = ?", [botId]).catch(() => {});
                    return;
                }
                state.status = 'connecting';
                state.lastError = `Reconnecting after gateway close (${code}${reasonText ? `: ${reasonText}` : ''})`;
                state.reconnectAttempt = (state.reconnectAttempt || 0) + 1;
                const delayMs = Math.min(30_000, 2000 * Math.pow(1.6, Math.min(state.reconnectAttempt, 6)));
                state.reconnectTimer = setTimeout(connectGateway, delayMs);
            });

            ws.on('error', (err) => {
                state.lastError = err.message;
            });
        };

        connectGateway();
    }

    async stopBot(botId: number): Promise<void> {
        const state = this.bots.get(botId);
        if (state) {
            state.manualStop = true;
            if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
            if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
            if (state.presenceTimer) clearInterval(state.presenceTimer);
            try { state.ws?.close(1000, 'Stopped by admin'); } catch {}
            this.bots.delete(botId);
        }
        await db.execute("UPDATE discord_bots SET status = 'offline' WHERE id = ?", [botId]).catch(() => {});
    }

    private async checkExpirations(): Promise<void> {
        try {
            const rows = await db.query<any>("SELECT * FROM servers WHERE expires_at IS NOT NULL AND (status IS NULL OR status != 'suspended')");
            const firstBotRaw = await db.queryOne<any>("SELECT * FROM discord_bots WHERE status = 'online' LIMIT 1");
            const firstBotToken = firstBotRaw?.token ? decryptSecret(String(firstBotRaw.token)) : '';
            const brand = await this.getBotBrand(firstBotRaw);
            const now = Date.now();

            for (const s of rows) {
                const rawExp = (s.expires_at as unknown) instanceof Date ? (s.expires_at as unknown as Date).toISOString() : String(s.expires_at);
                const expMs = new Date(rawExp.includes('T') ? rawExp : rawExp.replace(' ', 'T') + 'Z').getTime();
                const msLeft = expMs - now;
                if (msLeft <= 0) {
                    await this.triggerServerPower(s.id, 'kill').catch(() => {});
                    await db.execute("UPDATE servers SET status = 'suspended' WHERE id = ?", [s.id]);
                    if (firstBotToken && s.owner_discord_id) {
                        await this.sendDM(firstBotToken, s.owner_discord_id, {
                            embeds: [{
                                title: `${brand.brandName} — Server Suspended (Expired)`,
                                color: 0xef4444,
                                description: `Your server **${s.name}** expired and was suspended (all data is safe). Contact Admin to renew.`,
                                footer: { text: brand.embedFooter },
                            }],
                        });
                    }
                } else if (msLeft <= 3 * 86_400_000 && !s.expiry_warned_at) {
                    const days = Math.ceil(msLeft / 86_400_000);
                    await db.execute('UPDATE servers SET expiry_warned_at = CURRENT_TIMESTAMP WHERE id = ?', [s.id]);
                    const warnCmd = `say [${brand.brandName}] Warning: Server expires in ${days} day(s)!`;
                    try {
                        const node = await getNodeForServer(s.node_id);
                        if (isRemoteNode(node)) {
                            await callRemoteNode(node!, 'POST', `/agent/servers/${s.uuid}/command`, { command: warnCmd }).catch(() => {});
                        } else {
                            processManager.sendCommand(s.uuid, warnCmd);
                        }
                    } catch {
                        // offline
                    }
                    if (firstBotToken && s.owner_discord_id) {
                        await this.sendDM(firstBotToken, s.owner_discord_id, {
                            embeds: [{
                                title: `${brand.brandName} — Server Expiry Warning`,
                                color: 0xf59e0b,
                                description: `Your server **${s.name}** will expire in **${days} day(s)**.`,
                                footer: { text: brand.embedFooter },
                            }],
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
