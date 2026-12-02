import fs from 'node:fs';
import path from 'node:path';

export interface OnlinePlayer {
    name: string;
    uuid?: string;
    ip?: string;
    joinedAt: number;
}

export interface PlayerListEntry {
    name: string;
    uuid?: string;
    level?: number;
    reason?: string;
    created?: string;
    source?: string;
}

export interface ServerPlayersSnapshot {
    online: OnlinePlayer[];
    maxPlayers: number;
    tps: [number, number, number] | null;
    ops: PlayerListEntry[];
    whitelist: PlayerListEntry[];
    whitelistEnabled: boolean;
    banned: PlayerListEntry[];
    recentEvents: Array<{ type: string; message: string; at: number }>;
}

interface ServerPlayerRuntime {
    online: Map<string, OnlinePlayer>;
    maxPlayers: number;
    tps: [number, number, number] | null;
    recentEvents: Array<{ type: string; message: string; at: number }>;
}

const SAFE_PLAYER_NAME = /^[a-zA-Z0-9_.*-]{1,32}$/;

class MinecraftPlayerManager {
    private runtime = new Map<string, ServerPlayerRuntime>();

    private getRuntime(uuid: string): ServerPlayerRuntime {
        let entry = this.runtime.get(uuid);
        if (!entry) {
            entry = {
                online: new Map<string, OnlinePlayer>(),
                maxPlayers: 20,
                tps: null,
                recentEvents: [],
            };
            this.runtime.set(uuid, entry);
        }
        return entry;
    }

    clearOnline(uuid: string): void {
        const entry = this.getRuntime(uuid);
        entry.online.clear();
        entry.tps = null;
    }

    private pushEvent(entry: ServerPlayerRuntime, type: string, message: string): void {
        entry.recentEvents.unshift({ type, message, at: Date.now() });
        if (entry.recentEvents.length > 40) {
            entry.recentEvents.length = 40;
        }
    }

    ingestLogLine(uuid: string, rawLine: string): void {
        const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim();
        if (!line) return;
        const entry = this.getRuntime(uuid);

        // UUID of player Steve is <uuid>
        const uuidMatch = line.match(/UUID of player ([a-zA-Z0-9_]{1,32}) is ([a-f0-9-]{32,36})/i);
        if (uuidMatch) {
            const name = uuidMatch[1];
            const existing = entry.online.get(name.toLowerCase());
            entry.online.set(name.toLowerCase(), {
                name,
                uuid: uuidMatch[2],
                ip: existing?.ip,
                joinedAt: existing?.joinedAt || Date.now(),
            });
            return;
        }

        // Paper/Vanilla join: Steve[/127.0.0.1:54321] logged in with entity id ...
        const loginMatch = line.match(/:\s*([a-zA-Z0-9_]{1,32})\[\/([^\]]+)\]\s+logged in/i);
        if (loginMatch) {
            const name = loginMatch[1];
            const ip = loginMatch[2];
            const prev = entry.online.get(name.toLowerCase());
            entry.online.set(name.toLowerCase(), {
                name,
                uuid: prev?.uuid,
                ip,
                joinedAt: Date.now(),
            });
            this.pushEvent(entry, 'join', `${name} joined the server`);
            return;
        }

        // Generic chat/join message: <Steve> joined the game
        const joinedGameMatch = line.match(/:\s*([a-zA-Z0-9_]{1,32})\s+joined the game/i);
        if (joinedGameMatch) {
            const name = joinedGameMatch[1];
            if (!entry.online.has(name.toLowerCase())) {
                entry.online.set(name.toLowerCase(), { name, joinedAt: Date.now() });
                this.pushEvent(entry, 'join', `${name} joined the game`);
            }
            return;
        }

        // Disconnect / leave
        const lostConnMatch = line.match(/:\s*([a-zA-Z0-9_]{1,32})\s+(?:lost connection|left the game)/i);
        if (lostConnMatch) {
            const name = lostConnMatch[1];
            if (entry.online.delete(name.toLowerCase())) {
                this.pushEvent(entry, 'leave', `${name} disconnected`);
            }
            return;
        }

        // `list` command output: There are 2 of a max of 20 players online: Steve, Alex
        const listMatch = line.match(/There are (\d+) of a max(?:imum)? of (\d+) players online:\s*(.*)$/i);
        if (listMatch) {
            entry.maxPlayers = Number(listMatch[2]) || entry.maxPlayers;
            const rawNames = (listMatch[3] || '')
                .split(',')
                .map((s) => s.trim())
                .filter((s) => SAFE_PLAYER_NAME.test(s));
            const nextMap = new Map<string, OnlinePlayer>();
            for (const n of rawNames) {
                const prev = entry.online.get(n.toLowerCase());
                nextMap.set(n.toLowerCase(), prev || { name: n, joinedAt: Date.now() });
            }
            entry.online = nextMap;
            return;
        }

        // `tps` command output: TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0
        const tpsMatch = line.match(/TPS from last [^:]+:\s*\*?([\d.]+),\s*\*?([\d.]+),\s*\*?([\d.]+)/i);
        if (tpsMatch) {
            entry.tps = [Number(tpsMatch[1]), Number(tpsMatch[2]), Number(tpsMatch[3])];
        }
    }

    private readJsonArray<T = any>(filePath: string): T[] {
        try {
            if (!fs.existsSync(filePath)) return [];
            const raw = fs.readFileSync(filePath, 'utf8').trim();
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    private readServerPropertiesMeta(serverDir: string): { maxPlayers: number; whitelistEnabled: boolean } {
        const propsPath = path.join(serverDir, 'server.properties');
        let maxPlayers = 20;
        let whitelistEnabled = false;
        try {
            if (fs.existsSync(propsPath)) {
                const raw = fs.readFileSync(propsPath, 'utf8');
                for (const line of raw.split(/\r?\n/)) {
                    if (line.startsWith('max-players=')) {
                        const val = Number(line.split('=')[1]?.trim());
                        if (Number.isFinite(val) && val > 0) maxPlayers = val;
                    } else if (line.startsWith('white-list=')) {
                        whitelistEnabled = line.split('=')[1]?.trim().toLowerCase() === 'true';
                    }
                }
            }
        } catch {
            // ignore
        }
        return { maxPlayers, whitelistEnabled };
    }

    getSnapshot(serverUuid: string, serverDir: string): ServerPlayersSnapshot {
        const rt = this.getRuntime(serverUuid);
        const props = this.readServerPropertiesMeta(serverDir);
        const opsRaw = this.readJsonArray<any>(path.join(serverDir, 'ops.json'));
        const whitelistRaw = this.readJsonArray<any>(path.join(serverDir, 'whitelist.json'));
        const bannedRaw = this.readJsonArray<any>(path.join(serverDir, 'banned-players.json'));

        return {
            online: Array.from(rt.online.values()),
            maxPlayers: rt.maxPlayers || props.maxPlayers,
            tps: rt.tps,
            ops: opsRaw.map((o) => ({ name: String(o.name || ''), uuid: o.uuid, level: o.level })),
            whitelist: whitelistRaw.map((w) => ({ name: String(w.name || ''), uuid: w.uuid })),
            whitelistEnabled: props.whitelistEnabled,
            banned: bannedRaw.map((b) => ({
                name: String(b.name || ''),
                uuid: b.uuid,
                reason: b.reason,
                created: b.created,
                source: b.source,
            })),
            recentEvents: rt.recentEvents,
        };
    }

    sanitizePlayerName(name: string): string {
        const clean = String(name || '').trim();
        if (!SAFE_PLAYER_NAME.test(clean)) {
            throw new Error('Invalid player name. Use 1-32 alphanumeric, underscore, dot, or hyphen characters.');
        }
        return clean;
    }

    sanitizeTextArg(text: string, fallback = ''): string {
        return String(text ?? fallback)
            .replace(/[\r\n\0]/g, ' ')
            .trim()
            .slice(0, 180);
    }

    buildPlayerCommand(
        action: string,
        opts: { player?: string; reason?: string; gamemode?: string; target?: string; message?: string; item?: string; amount?: number; value?: string }
    ): { command: string; eventSummary: string } {
        switch (action) {
            case 'refresh':
                return { command: 'list', eventSummary: 'Requested live player list' };
            case 'tps':
                return { command: 'tps', eventSummary: 'Requested server TPS' };
            case 'kick': {
                const p = this.sanitizePlayerName(opts.player || '');
                const r = this.sanitizeTextArg(opts.reason || '', 'Kicked by Astro Cloud Console');
                return { command: `kick ${p} ${r}`, eventSummary: `Kicked ${p}` };
            }
            case 'ban': {
                const p = this.sanitizePlayerName(opts.player || '');
                const r = this.sanitizeTextArg(opts.reason || '', 'Banned by Astro Cloud Console');
                return { command: `ban ${p} ${r}`, eventSummary: `Banned ${p}` };
            }
            case 'pardon': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `pardon ${p}`, eventSummary: `Unbanned ${p}` };
            }
            case 'op': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `op ${p}`, eventSummary: `Granted OP to ${p}` };
            }
            case 'deop': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `deop ${p}`, eventSummary: `Removed OP from ${p}` };
            }
            case 'whitelist_add': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `whitelist add ${p}`, eventSummary: `Whitelisted ${p}` };
            }
            case 'whitelist_remove': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `whitelist remove ${p}`, eventSummary: `Removed ${p} from whitelist` };
            }
            case 'whitelist_on':
                return { command: 'whitelist on', eventSummary: 'Enabled whitelist' };
            case 'whitelist_off':
                return { command: 'whitelist off', eventSummary: 'Disabled whitelist' };
            case 'gamemode': {
                const p = this.sanitizePlayerName(opts.player || '');
                const gm = String(opts.gamemode || 'survival').toLowerCase();
                if (!['survival', 'creative', 'adventure', 'spectator'].includes(gm)) {
                    throw new Error('Invalid gamemode.');
                }
                return { command: `gamemode ${gm} ${p}`, eventSummary: `Set ${p} to ${gm}` };
            }
            case 'heal': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `effect give ${p} minecraft:instant_health 1 10`, eventSummary: `Healed ${p}` };
            }
            case 'feed': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `effect give ${p} minecraft:saturation 1 10`, eventSummary: `Fed ${p}` };
            }
            case 'kill': {
                const p = this.sanitizePlayerName(opts.player || '');
                return { command: `kill ${p}`, eventSummary: `Killed ${p}` };
            }
            case 'tp': {
                const p = this.sanitizePlayerName(opts.player || '');
                const target = this.sanitizePlayerName(opts.target || '');
                return { command: `tp ${p} ${target}`, eventSummary: `Teleported ${p} to ${target}` };
            }
            case 'msg': {
                const p = this.sanitizePlayerName(opts.player || '');
                const msg = this.sanitizeTextArg(opts.message || '', '');
                if (!msg) throw new Error('Message text is required.');
                return { command: `tell ${p} ${msg}`, eventSummary: `Messaged ${p}` };
            }
            case 'say': {
                const msg = this.sanitizeTextArg(opts.message || '', '');
                if (!msg) throw new Error('Broadcast message is required.');
                return { command: `say ${msg}`, eventSummary: `Broadcasted announcement` };
            }
            case 'time': {
                const val = ['day', 'noon', 'night', 'midnight'].includes(String(opts.value || ''))
                    ? String(opts.value)
                    : 'day';
                return { command: `time set ${val}`, eventSummary: `Set world time to ${val}` };
            }
            case 'weather': {
                const val = ['clear', 'rain', 'thunder'].includes(String(opts.value || ''))
                    ? String(opts.value)
                    : 'clear';
                return { command: `weather ${val}`, eventSummary: `Set weather to ${val}` };
            }
            default:
                throw new Error(`Unsupported player management action: ${action}`);
        }
    }
}

export const playerManager = new MinecraftPlayerManager();
