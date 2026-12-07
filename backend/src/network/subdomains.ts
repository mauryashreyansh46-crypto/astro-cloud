import dns from 'node:dns/promises';
import { config } from '../config/index';
import { db } from '../database/connection';
import { decryptSecret, encryptSecret } from '../utils/crypto';
import { logger } from '../utils/logger';

export interface RoutingSettings {
    baseDomain: string;
    targetRaw: string;
    targetHost: string;
    targetPort: number | null;
    routerEnabled: boolean;
    routerPort: number;
    routerAutoBore: boolean;
    autoSubdomain: boolean;
    cfZoneId: string;
    cfApiToken: string;
    hasCfToken: boolean;
}

type RelayEndpointProvider = () => { host: string; port: number } | null;
let routerRelayProvider: RelayEndpointProvider | null = null;

export function registerRouterRelayEndpointProvider(fn: RelayEndpointProvider): void {
    routerRelayProvider = fn;
}

export function getActiveRouterRelayEndpoint(): { host: string; port: number } | null {
    try {
        return routerRelayProvider ? routerRelayProvider() : null;
    } catch {
        return null;
    }
}

export function parseHostAndPort(rawInput?: string | null): { raw: string; host: string; port: number | null } {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return { raw: '', host: '', port: null };
    let host = '';
    let port: number | null = null;
    try {
        if (/^https?:\/\//i.test(trimmed)) {
            const u = new URL(trimmed);
            host = u.hostname.toLowerCase().replace(/\.+$/, '');
            if (u.port) {
                const p = Number(u.port);
                if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p;
            }
            return { raw: port ? `${host}:${port}` : host, host, port };
        }
    } catch {
        // fall through
    }
    const stripped = trimmed
        .replace(/^https?:\/\//i, '')
        .split('/')[0]
        .split('?')[0]
        .trim();
    const m = stripped.match(/^([^:\s]+):(\d{1,5})$/);
    if (m) {
        host = m[1].toLowerCase().replace(/\.+$/, '');
        const p = Number(m[2]);
        if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p;
    } else {
        host = stripped.replace(/:\d+$/, '').toLowerCase().replace(/\.+$/, '');
    }
    return { raw: host ? (port ? `${host}:${port}` : host) : '', host, port };
}

const RESERVED_SUBDOMAINS = new Set([
    'panel', 'dash', 'dashboard', 'cp', 'cpanel', 'admin', 'www', 'web', 'app', 'api',
    'mail', 'webmail', 'smtp', 'imap', 'pop', 'mx', 'ftp', 'sftp', 'ssh', 'vpn',
    'ns', 'ns1', 'ns2', 'ns3', 'ns4', 'dns', 'cdn', 'static', 'assets', 'media', 'files',
    'status', 'monitor', 'metrics', 'health', 'billing', 'shop', 'store', 'support', 'help', 'docs',
    'auth', 'login', 'sso', 'oauth', 'account', 'accounts', 'user', 'users',
    'node', 'nodes', 'node1', 'node2', 'node3', 'daemon', 'wings', 'agent', 'relay', 'proxy', 'gateway', 'router',
    'db', 'mysql', 'postgres', 'redis', 'sqlite', 'phpmyadmin', 'pma',
    'bot', 'bots', 'discord', 'webhook', 'webhooks', 'ws', 'wss',
    'root', 'localhost', 'local', 'internal', 'test', 'dev', 'staging', 'beta', 'demo', 'default', 'null', 'undefined',
]);

// Common multi-label free/country DNS suffixes so `panel.pinehut.dpdns.org` -> `pinehut.dpdns.org` (NOT `dpdns.org`!)
const MULTI_PART_SUFFIXES = new Set([
    'dpdns.org', 'eu.org', 'pp.ua', 'co.uk', 'org.uk', 'co.in', 'net.in', 'org.in',
    'com.au', 'com.br', 'co.jp', 'co.nz', 'co.za', 'com.tr', 'com.mx', 'com.sg',
    'duckdns.org', 'ddns.net', 'hopto.org', 'zapto.org', 'sytes.net', 'servegame.com',
    'myftp.org', 'no-ip.org', 'us.kg', 'qzz.io', 'indevs.in', 'is-a.dev', 'js.org',
    'github.io', 'pages.dev', 'workers.dev', 'trycloudflare.com', 'e2b.app', 'joinmc.link',
]);

const PANEL_PREFIXES = new Set(['panel', 'dash', 'dashboard', 'cp', 'admin', 'app', 'www', 'mc-panel', 'control']);

export function extractHostOnly(rawInput?: string | null): string {
    const raw = String(rawInput || '').trim();
    if (!raw) return '';
    try {
        if (/^https?:\/\//i.test(raw)) {
            return new URL(raw).hostname.toLowerCase().replace(/\.+$/, '');
        }
    } catch {
        // fall through
    }
    return raw
        .replace(/^https?:\/\//i, '')
        .split('/')[0]
        .split('?')[0]
        .replace(/:\d+$/, '')
        .toLowerCase()
        .replace(/\.+$/, '');
}

function isIpLiteral(host: string): boolean {
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/**
 * Derives the clean play base domain from the panel URL / Host header.
 * Example: `https://panel.pinehut.dpdns.org` -> `pinehut.dpdns.org`
 * Example: `https://pinehut.com` -> `pinehut.com`
 */
export function deriveBaseDomainFromHost(rawInput?: string | null): string {
    const host = extractHostOnly(rawInput);
    if (!host || host === 'localhost' || isIpLiteral(host)) return '';
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return '';

    const last2 = parts.slice(-2).join('.');
    const isMultiSuffix = MULTI_PART_SUFFIXES.has(last2);
    const minRootParts = isMultiSuffix ? 3 : 2;

    if (parts.length > minRootParts && PANEL_PREFIXES.has(parts[0])) {
        return parts.slice(1).join('.');
    }
    return host;
}

/**
 * Converts a server name or user input into a valid DNS subdomain label.
 * Example: `"Hell SMP"` -> `"hellsmp"`, `"my-pvp_2"` -> `"my-pvp-2"`
 */
export function slugifySubdomain(input: string): string {
    const raw = String(input || '').trim().toLowerCase();
    if (!raw) return '';
    // Keep explicit hyphens, drop spaces cleanly so "Hell SMP" -> "hellsmp"
    const cleaned = raw
        .replace(/\s+/g, '')
        .replace(/_/g, '-')
        .replace(/[^a-z0-9-]+/g, '')
        .replace(/-{2,}/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32)
        .replace(/-+$/, '');
    return cleaned;
}

export function validateSubdomainLabel(raw: string): { valid: boolean; label: string; error?: string } {
    const label = slugifySubdomain(raw);
    if (!label || label.length < 3) {
        return { valid: false, label, error: 'Subdomain must be at least 3 characters (letters, numbers, hyphens).' };
    }
    if (label.length > 32) {
        return { valid: false, label: label.slice(0, 32), error: 'Subdomain cannot exceed 32 characters.' };
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(label)) {
        return {
            valid: false,
            label,
            error: 'Use only lowercase letters (a-z), numbers (0-9), and hyphens (-). Cannot start or end with a hyphen.',
        };
    }
    if (RESERVED_SUBDOMAINS.has(label)) {
        return { valid: false, label, error: `"${label}" is a reserved system name. Please choose another name.` };
    }
    return { valid: true, label };
}

export function formatSubdomainFqdn(label?: string | null, baseDomain?: string | null): string | null {
    const cleanLabel = String(label || '').trim().toLowerCase();
    const cleanBase = extractHostOnly(baseDomain);
    if (!cleanLabel) return null;
    if (!cleanBase) return cleanLabel;
    if (cleanLabel.endsWith(`.${cleanBase}`)) return cleanLabel;
    return `${cleanLabel}.${cleanBase}`;
}

export function validateCustomDomain(raw: string): { valid: boolean; domain: string; error?: string } {
    const domain = extractHostOnly(raw);
    if (!domain) return { valid: true, domain: '' };
    if (domain.length > 190) {
        return { valid: false, domain, error: 'Custom domain is too long (max 190 characters).' };
    }
    if (domain === 'localhost' || isIpLiteral(domain)) {
        return { valid: false, domain, error: 'Enter a valid domain name (e.g. play.myserver.com), not an IP address.' };
    }
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(domain)) {
        return { valid: false, domain, error: 'Invalid domain format. Example: play.myserver.com or mc.example.org' };
    }
    return { valid: true, domain };
}

let routingCache: { at: number; data: RoutingSettings } | null = null;
const ROUTING_TTL_MS = 10_000;

export function invalidateRoutingSettingsCache(): void {
    routingCache = null;
}

export async function getRoutingSettings(forceFresh = false, reqHost?: string | null): Promise<RoutingSettings> {
    const now = Date.now();
    if (!forceFresh && routingCache && now - routingCache.at < ROUTING_TTL_MS) {
        const cached = routingCache.data;
        if (!cached.baseDomain && reqHost) {
            const derived = deriveBaseDomainFromHost(reqHost);
            if (derived) return { ...cached, baseDomain: derived };
        }
        return cached;
    }

    const map: Record<string, string> = {};
    try {
        const rows = await db.query<{ key: string; value: string }>(
            `SELECT \`key\`, value FROM settings WHERE \`key\` IN (
                'settings:network:base_domain',
                'settings:network:target_host',
                'settings:network:router_enabled',
                'settings:network:router_port',
                'settings:network:router_auto_bore',
                'settings:network:auto_subdomain',
                'settings:network:cf_zone_id',
                'settings:network:cf_api_token',
                'settings:bot:panel_url',
                'settings:app:url'
            )`
        );
        for (const r of rows) map[r.key] = String(r.value ?? '');
    } catch {
        // fallback to env
    }

    let activePlayDomain = '';
    let activePlayTarget = '';
    try {
        const activeRow = await db.queryOne<{ domain: string; target_host: string | null }>(
            'SELECT domain, target_host FROM play_domains WHERE is_active = 1 ORDER BY id ASC LIMIT 1'
        );
        if (activeRow?.domain) {
            activePlayDomain = extractHostOnly(activeRow.domain);
            activePlayTarget = parseHostAndPort(activeRow.target_host || '').raw;
        }
    } catch {
        // play_domains table may not exist yet before migration 008
    }

    const configuredBase = extractHostOnly(map['settings:network:base_domain'] || process.env.PLAY_BASE_DOMAIN || '');
    const derivedBase =
        configuredBase ||
        activePlayDomain ||
        deriveBaseDomainFromHost(map['settings:app:url']) ||
        deriveBaseDomainFromHost(map['settings:bot:panel_url']) ||
        deriveBaseDomainFromHost(config.appUrl) ||
        deriveBaseDomainFromHost(reqHost) ||
        '';

    const parsedTarget = parseHostAndPort(
        map['settings:network:target_host'] || activePlayTarget || process.env.PLAY_TARGET_HOST || ''
    );
    const routerEnabledRaw = map['settings:network:router_enabled'] ?? process.env.MC_ROUTER_ENABLED ?? 'false';
    const routerEnabled = String(routerEnabledRaw).toLowerCase() === 'true' || routerEnabledRaw === '1';
    const parsedPort = Number(map['settings:network:router_port'] || process.env.MC_ROUTER_PORT || 25565);
    const routerPort = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 25565;
    const autoBoreRaw = map['settings:network:router_auto_bore'] ?? process.env.MC_ROUTER_AUTO_BORE ?? 'false';
    const routerAutoBore = String(autoBoreRaw).toLowerCase() === 'true' || autoBoreRaw === '1';
    const autoSubRaw = map['settings:network:auto_subdomain'] ?? 'true';
    const autoSubdomain = String(autoSubRaw).toLowerCase() !== 'false' && autoSubRaw !== '0';
    const cfZoneId = (map['settings:network:cf_zone_id'] || process.env.CF_DNS_ZONE_ID || '').trim();
    const rawEncToken = (map['settings:network:cf_api_token'] || '').trim();
    const cfApiToken = (rawEncToken ? decryptSecret(rawEncToken) : process.env.CF_DNS_API_TOKEN || '') || '';

    const data: RoutingSettings = {
        baseDomain: derivedBase,
        targetRaw: parsedTarget.raw,
        targetHost: parsedTarget.host,
        targetPort: parsedTarget.port,
        routerEnabled,
        routerPort,
        routerAutoBore,
        autoSubdomain,
        cfZoneId,
        cfApiToken: cfApiToken.trim(),
        hasCfToken: Boolean(cfApiToken.trim()),
    };
    routingCache = { at: now, data };
    return data;
}

export async function saveRoutingSetting(key: string, value: string, encrypt = false): Promise<void> {
    const stored = encrypt && value ? encryptSecret(value) : value;
    const existing = await db.queryOne<{ id: number }>('SELECT id FROM settings WHERE `key` = ?', [key]);
    if (existing) {
        await db.execute('UPDATE settings SET value = ? WHERE `key` = ?', [stored, key]);
    } else {
        await db.execute('INSERT INTO settings (`key`, value) VALUES (?, ?)', [key, stored]);
    }
    invalidateRoutingSettingsCache();
}

export interface AvailabilityResult {
    ok: boolean;
    label: string;
    fqdn: string | null;
    baseDomain: string;
    conflictField?: 'name' | 'subdomain';
    message?: string;
    suggestion?: string;
}

async function suggestFreeSubdomain(baseLabel: string, excludeServerId?: number): Promise<string> {
    const stem = (baseLabel || 'srv').slice(0, 26).replace(/-+$/, '') || 'srv';
    for (let i = 2; i <= 99; i++) {
        const candidate = `${stem}${i}`;
        if (RESERVED_SUBDOMAINS.has(candidate)) continue;
        const clash = excludeServerId
            ? await db.queryOne<{ id: number }>('SELECT id FROM servers WHERE LOWER(subdomain) = ? AND id != ? LIMIT 1', [
                  candidate,
                  excludeServerId,
              ])
            : await db.queryOne<{ id: number }>('SELECT id FROM servers WHERE LOWER(subdomain) = ? LIMIT 1', [candidate]);
        if (!clash) return candidate;
    }
    return `${stem}-${Math.floor(100 + Math.random() * 899)}`;
}

/**
 * Checks whether a server name AND/OR subdomain is unique and valid across ALL servers.
 * Prevents two servers from sharing the same name or subdomain!
 */
export async function checkServerIdentityAvailable(opts: {
    name?: string;
    subdomain?: string;
    excludeServerId?: number;
    reqHost?: string | null;
}): Promise<AvailabilityResult> {
    const settings = await getRoutingSettings(false, opts.reqHost);
    const baseDomain = settings.baseDomain;
    const rawSub = opts.subdomain !== undefined && String(opts.subdomain).trim() !== '' ? String(opts.subdomain) : String(opts.name || '');

    // 1. Check exact duplicate server name (case-insensitive)
    if (opts.name !== undefined && String(opts.name).trim() !== '') {
        const cleanName = String(opts.name).trim();
        const nameClash = opts.excludeServerId
            ? await db.queryOne<{ id: number; name: string }>(
                  'SELECT id, name FROM servers WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1',
                  [cleanName, opts.excludeServerId]
              )
            : await db.queryOne<{ id: number; name: string }>(
                  'SELECT id, name FROM servers WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1',
                  [cleanName]
              );
        if (nameClash) {
            const stem = slugifySubdomain(rawSub || cleanName) || 'server';
            const suggestion = await suggestFreeSubdomain(stem, opts.excludeServerId);
            return {
                ok: false,
                label: stem,
                fqdn: formatSubdomainFqdn(stem, baseDomain),
                baseDomain,
                conflictField: 'name',
                message: `Server name "${cleanName}" is already taken! Please choose a different name (e.g. "${suggestion}").`,
                suggestion,
            };
        }
    }

    // 2. Validate & check subdomain uniqueness
    const check = validateSubdomainLabel(rawSub);
    if (!check.valid) {
        return {
            ok: false,
            label: check.label,
            fqdn: formatSubdomainFqdn(check.label, baseDomain),
            baseDomain,
            conflictField: 'subdomain',
            message: check.error,
        };
    }

    const subClash = opts.excludeServerId
        ? await db.queryOne<{ id: number; name: string }>(
              'SELECT id, name FROM servers WHERE LOWER(subdomain) = ? AND id != ? LIMIT 1',
              [check.label, opts.excludeServerId]
          )
        : await db.queryOne<{ id: number; name: string }>(
              'SELECT id, name FROM servers WHERE LOWER(subdomain) = ? LIMIT 1',
              [check.label]
          );

    const fqdn = formatSubdomainFqdn(check.label, baseDomain);
    if (subClash) {
        const suggestion = await suggestFreeSubdomain(check.label, opts.excludeServerId);
        return {
            ok: false,
            label: check.label,
            fqdn,
            baseDomain,
            conflictField: 'subdomain',
            message: `Subdomain "${fqdn || check.label}" is already taken! Please choose a different name (try "${suggestion}").`,
            suggestion,
        };
    }

    return { ok: true, label: check.label, fqdn, baseDomain };
}

export async function checkCustomDomainAvailable(
    rawDomain: string,
    excludeServerId?: number
): Promise<{ ok: boolean; domain: string; message?: string }> {
    const parsed = validateCustomDomain(rawDomain);
    if (!parsed.valid) {
        return { ok: false, domain: parsed.domain, message: parsed.error };
    }
    if (!parsed.domain) {
        return { ok: true, domain: '' };
    }
    const clash = excludeServerId
        ? await db.queryOne<{ id: number; name: string }>(
              'SELECT id, name FROM servers WHERE LOWER(custom_domain) = ? AND id != ? LIMIT 1',
              [parsed.domain, excludeServerId]
          )
        : await db.queryOne<{ id: number; name: string }>(
              'SELECT id, name FROM servers WHERE LOWER(custom_domain) = ? LIMIT 1',
              [parsed.domain]
          );
    if (clash) {
        return {
            ok: false,
            domain: parsed.domain,
            message: `Domain "${parsed.domain}" is already connected to another server. Please use a different domain.`,
        };
    }
    return { ok: true, domain: parsed.domain };
}

/**
 * Generates a guaranteed-unique subdomain for existing-server migration / disk recovery
 * so zero existing or recovered servers ever fail import due to a name collision.
 */
export async function allocateUniqueSubdomainForRecovery(baseName: string, uuidShort: string): Promise<string> {
    const cleanShort = String(uuidShort || 'srv').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'srv';
    let base = slugifySubdomain(baseName);
    if (!base || base.length < 3 || RESERVED_SUBDOMAINS.has(base)) {
        base = `mc-${cleanShort}`;
    }
    const exact = await db.queryOne<{ id: number }>('SELECT id FROM servers WHERE LOWER(subdomain) = ? LIMIT 1', [base]);
    if (!exact) return base;

    const withShort = `${base.slice(0, 24).replace(/-+$/, '')}-${cleanShort.slice(0, 4)}`;
    const clash2 = await db.queryOne<{ id: number }>('SELECT id FROM servers WHERE LOWER(subdomain) = ? LIMIT 1', [withShort]);
    if (!clash2) return withShort;

    return await suggestFreeSubdomain(base);
}

/**
 * Backfills `subdomain` on any legacy/existing servers that have `subdomain IS NULL`.
 * Safe, idempotent, runs automatically on startup.
 */
export async function backfillExistingServerSubdomains(): Promise<number> {
    try {
        const missing = await db.query<{ id: number; name: string; uuidShort: string }>(
            "SELECT id, name, uuidShort FROM servers WHERE subdomain IS NULL OR TRIM(subdomain) = '' ORDER BY id ASC"
        );
        let updated = 0;
        for (const s of missing) {
            const label = await allocateUniqueSubdomainForRecovery(s.name, s.uuidShort);
            try {
                await db.execute('UPDATE servers SET subdomain = ? WHERE id = ?', [label, s.id]);
                updated++;
            } catch {
                // skip rare race
            }
        }
        if (updated > 0) {
            logger.info(`Auto-assigned unique subdomains for ${updated} existing server(s)`);
        }
        return updated;
    } catch (err) {
        logger.warn('Subdomain backfill skipped', { err: (err as Error).message });
        return 0;
    }
}

/**
 * Auto-detects the Cloudflare Zone ID from `baseDomain` using `GET /zones?name=...`
 * whenever the admin provided a Cloudflare API Token without manually copying the Zone ID.
 */
export async function resolveCloudflareZoneId(
    apiToken: string,
    baseDomain: string,
    configuredZoneId?: string
): Promise<{ zoneId: string; error?: string }> {
    const existing = String(configuredZoneId || '').trim();
    if (existing) return { zoneId: existing };
    const cleanDom = extractHostOnly(baseDomain);
    if (!apiToken || !cleanDom) return { zoneId: '', error: 'Missing Cloudflare API token or Base Play Domain.' };

    const parts = cleanDom.split('.').filter(Boolean);
    const candidates: string[] = [];
    for (let i = 0; i <= Math.max(0, parts.length - 2); i++) {
        candidates.push(parts.slice(i).join('.'));
    }

    const headers = { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' };
    for (const cand of candidates) {
        try {
            const res = await fetch(
                `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(cand)}&status=active&per_page=1`,
                { headers, signal: AbortSignal.timeout(8000) }
            );
            const data = (await res.json().catch(() => ({}))) as any;
            const foundId = String(data?.result?.[0]?.id || '').trim();
            if (res.ok && data?.success && foundId) {
                await saveRoutingSetting('settings:network:cf_zone_id', foundId).catch(() => {});
                logger.info(`Auto-detected Cloudflare Zone ID for ${cand}`, { zoneId: foundId });
                return { zoneId: foundId };
            }
        } catch {
            // try next suffix
        }
    }
    return {
        zoneId: '',
        error: `Could not auto-detect Cloudflare Zone ID for "${cleanDom}". Grant Zone:Read permission or paste Zone ID manually.`,
    };
}

function isIpv4Literal(host: string): boolean {
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(host || '').trim());
}

/**
 * Creates or updates a Grey-Cloud (DNS Only, proxied=false) A record in Cloudflare.
 * Used both for wildcard `*.<baseDomain>` AND for `mc-origin.<baseDomain>` when an SRV target is a bare IPv4.
 */
async function upsertCloudflareARecord(
    apiToken: string,
    zoneId: string,
    fqdn: string,
    ipv4: string,
    ttl = 120
): Promise<{ ok: boolean; recordId?: string; error?: string }> {
    const baseApi = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records`;
    const headers = { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' };
    try {
        const listRes = await fetch(
            `${baseApi}?type=A&name=${encodeURIComponent(fqdn)}&per_page=1`,
            { headers, signal: AbortSignal.timeout(8000) }
        );
        const listData = (await listRes.json().catch(() => ({}))) as any;
        const existingId = String(listData?.result?.[0]?.id || '').trim();

        const body = JSON.stringify({
            type: 'A',
            name: fqdn,
            content: ipv4,
            ttl,
            proxied: false, // MUST be Grey Cloud (DNS Only) — Orange Cloud blocks Minecraft TCP!
        });
        const res = await fetch(existingId ? `${baseApi}/${encodeURIComponent(existingId)}` : baseApi, {
            method: existingId ? 'PUT' : 'POST',
            headers,
            body,
            signal: AbortSignal.timeout(8000),
        });
        const data = (await res.json().catch(() => ({}))) as any;
        if (!res.ok || !data?.success) {
            return { ok: false, error: data?.errors?.[0]?.message || `Cloudflare API HTTP ${res.status}` };
        }
        return { ok: true, recordId: String(data?.result?.id || existingId || '') };
    } catch (err) {
        return { ok: false, error: (err as Error).message };
    }
}

async function findExistingCloudflareSrvId(
    apiToken: string,
    zoneId: string,
    srvName: string
): Promise<string | null> {
    try {
        const url =
            `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records` +
            `?type=SRV&name=${encodeURIComponent(srvName)}&per_page=1`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(8000),
        });
        const data = (await res.json().catch(() => ({}))) as any;
        const id = String(data?.result?.[0]?.id || '').trim();
        return id || null;
    } catch {
        return null;
    }
}

/**
 * Automatic Cloudflare DNS SRV Sync (supports Public IPv4, NAT playit.gg `host:port`, AND 1-click `bore.pub:port`!):
 * Creates or updates `_minecraft._tcp.<label>.<baseDomain>` -> `<targetHost>:<port>`
 * so Minecraft Java players join `<servername>.<baseDomain>` with ZERO port number!
 *  - Auto-detects Cloudflare Zone ID from API token if omitted.
 *  - Automatically maps bare IPv4 targets via a Grey-Cloud `mc-origin.<baseDomain>` A record (RFC 2782 compliant).
 *  - Handles duplicate record error 81057 by looking up & updating the existing record cleanly.
 */
export async function syncCloudflareSrvRecord(opts: {
    serverId: number;
    label: string;
    port: number;
    prevRecordId?: string | null;
    overrideTargetHost?: string | null;
    overrideTargetPort?: number | null;
    resolvedZoneId?: string | null;
}): Promise<{ synced: boolean; recordId?: string | null; target?: string; error?: string }> {
    const settings = await getRoutingSettings();
    if (!settings.cfApiToken || !settings.baseDomain) {
        return { synced: false };
    }

    const zoneRes = opts.resolvedZoneId
        ? { zoneId: opts.resolvedZoneId }
        : await resolveCloudflareZoneId(settings.cfApiToken, settings.baseDomain, settings.cfZoneId);
    if (!zoneRes.zoneId) {
        return { synced: false, error: zoneRes.error || 'Missing Cloudflare Zone ID.' };
    }

    const parsedOverride = opts.overrideTargetHost ? parseHostAndPort(opts.overrideTargetHost) : { raw: '', host: '', port: null };
    const relay = !parsedOverride.host ? getActiveRouterRelayEndpoint() : null;

    let rawHost = parsedOverride.host || settings.targetHost || relay?.host || '';
    let targetPort =
        (opts.overrideTargetPort && opts.overrideTargetPort >= 1 && opts.overrideTargetPort <= 65535
            ? opts.overrideTargetPort
            : null) ??
        parsedOverride.port ??
        (settings.targetHost ? settings.targetPort : null) ??
        (!settings.targetHost && relay ? relay.port : null) ??
        (settings.routerEnabled ? settings.routerPort : opts.port);

    if (!rawHost) {
        return {
            synced: false,
            error: 'Set Public Target Host (e.g. VPS IP or playit host:port) OR enable Built-In NAT Relay (bore.pub) in Admin Settings.',
        };
    }

    // RFC 2782 & Cloudflare forbid bare IPv4 inside SRV data.target -> map through Grey-Cloud mc-origin.<baseDomain>
    let srvTargetHost = rawHost;
    if (isIpv4Literal(rawHost)) {
        const originFqdn = `mc-origin.${settings.baseDomain}`;
        const aRes = await upsertCloudflareARecord(settings.cfApiToken, zoneRes.zoneId, originFqdn, rawHost, 120);
        if (!aRes.ok) {
            return { synced: false, error: `Failed to create origin A record (${originFqdn}): ${aRes.error}` };
        }
        srvTargetHost = originFqdn;
    }

    const cleanLabel = slugifySubdomain(opts.label) || opts.label.trim().toLowerCase();
    const srvName = `_minecraft._tcp.${cleanLabel}.${settings.baseDomain}`;
    const ttl = srvTargetHost.endsWith('bore.pub') ? 60 : 120;
    const payload = {
        type: 'SRV',
        name: srvName,
        ttl,
        data: {
            priority: 0,
            weight: 5,
            port: Number(targetPort || 25565),
            target: srvTargetHost,
        },
    };
    const headers = {
        Authorization: `Bearer ${settings.cfApiToken}`,
        'Content-Type': 'application/json',
    };
    try {
        const baseApi = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneRes.zoneId)}/dns_records`;
        let recId = String(opts.prevRecordId || '').trim();
        if (!recId) {
            recId = (await findExistingCloudflareSrvId(settings.cfApiToken, zoneRes.zoneId, srvName)) || '';
        }
        const isUpdate = Boolean(recId);
        const res = await fetch(isUpdate ? `${baseApi}/${encodeURIComponent(recId)}` : baseApi, {
            method: isUpdate ? 'PUT' : 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(8000),
        });
        const data = (await res.json().catch(() => ({}))) as any;
        if (!res.ok || !data?.success) {
            const cfCode = Number(data?.errors?.[0]?.code || 0);
            if (isUpdate && res.status === 404) {
                return await syncCloudflareSrvRecord({ ...opts, prevRecordId: null, resolvedZoneId: zoneRes.zoneId });
            }
            // Error 81057 = "The record already exists" -> fetch existing record ID and update via PUT
            if (!isUpdate && cfCode === 81057) {
                const found = await findExistingCloudflareSrvId(settings.cfApiToken, zoneRes.zoneId, srvName);
                if (found) {
                    return await syncCloudflareSrvRecord({ ...opts, prevRecordId: found, resolvedZoneId: zoneRes.zoneId });
                }
            }
            const errMsg = data?.errors?.[0]?.message || `Cloudflare API HTTP ${res.status}`;
            logger.warn('Cloudflare SRV sync failed', { serverId: opts.serverId, label: cleanLabel, err: errMsg });
            return { synced: false, error: errMsg };
        }
        const recordId = String(data.result?.id || recId || '');
        if (recordId) {
            await db.execute('UPDATE servers SET cf_dns_record_id = ? WHERE id = ?', [recordId, opts.serverId]);
        }
        return { synced: true, recordId, target: `${srvTargetHost}:${payload.data.port}` };
    } catch (err) {
        return { synced: false, error: (err as Error).message };
    }
}

export interface BulkDnsSyncResult {
    ok: boolean;
    baseDomain: string;
    resolvedZoneId: string;
    effectiveTarget: string | null;
    wildcardSynced: boolean;
    total: number;
    synced: number;
    failed: number;
    errors: string[];
}

/**
 * Syncs wildcard A record (when target is Public IPv4 on default port 25565) AND all servers'
 * `_minecraft._tcp.<subdomain>.<baseDomain>` SRV records to Cloudflare in one click!
 */
export async function syncAllServerCloudflareDns(opts?: {
    overrideTargetHost?: string | null;
    overrideTargetPort?: number | null;
}): Promise<BulkDnsSyncResult> {
    await backfillExistingServerSubdomains();
    const settings = await getRoutingSettings(true);
    const baseDomain = settings.baseDomain;
    if (!settings.cfApiToken) {
        return {
            ok: false,
            baseDomain,
            resolvedZoneId: settings.cfZoneId,
            effectiveTarget: null,
            wildcardSynced: false,
            total: 0,
            synced: 0,
            failed: 0,
            errors: ['Cloudflare DNS API Token is not configured yet.'],
        };
    }
    if (!baseDomain) {
        return {
            ok: false,
            baseDomain: '',
            resolvedZoneId: settings.cfZoneId,
            effectiveTarget: null,
            wildcardSynced: false,
            total: 0,
            synced: 0,
            failed: 0,
            errors: ['Base Play Domain is empty (e.g. hellsmp.dpdns.org).'],
        };
    }

    const zoneRes = await resolveCloudflareZoneId(settings.cfApiToken, baseDomain, settings.cfZoneId);
    if (!zoneRes.zoneId) {
        return {
            ok: false,
            baseDomain,
            resolvedZoneId: '',
            effectiveTarget: null,
            wildcardSynced: false,
            total: 0,
            synced: 0,
            failed: 0,
            errors: [zoneRes.error || 'Could not resolve Cloudflare Zone ID.'],
        };
    }

    const parsedOverride = opts?.overrideTargetHost ? parseHostAndPort(opts.overrideTargetHost) : { raw: '', host: '', port: null };
    const relay = !parsedOverride.host ? getActiveRouterRelayEndpoint() : null;
    const effectiveHost = parsedOverride.host || settings.targetHost || relay?.host || '';
    const effectivePort =
        opts?.overrideTargetPort ??
        parsedOverride.port ??
        (settings.targetHost ? settings.targetPort : null) ??
        (!settings.targetHost && relay ? relay.port : null) ??
        (settings.routerEnabled ? settings.routerPort : null);

    if (!effectiveHost) {
        return {
            ok: false,
            baseDomain,
            resolvedZoneId: zoneRes.zoneId,
            effectiveTarget: null,
            wildcardSynced: false,
            total: 0,
            synced: 0,
            failed: 0,
            errors: [
                'No target configured yet. Enter a Public Target Host (VPS IP or playit.gg host:port) OR turn ON Built-In Free NAT Relay (bore.pub).',
            ],
        };
    }

    const errors: string[] = [];
    let wildcardSynced = false;
    if (isIpv4Literal(effectiveHost)) {
        // Also ensure wildcard `*.<baseDomain>` Grey-Cloud A record exists so default-port 25565 joins work instantly!
        const wc = await upsertCloudflareARecord(settings.cfApiToken, zoneRes.zoneId, `*.${baseDomain}`, effectiveHost, 120);
        if (wc.ok) wildcardSynced = true;
        else errors.push(`Wildcard *.${baseDomain}: ${wc.error}`);
    }

    const servers = await db.query<{
        id: number;
        subdomain: string | null;
        cf_dns_record_id: string | null;
        port: number | null;
    }>(
        `SELECT s.id, s.subdomain, s.cf_dns_record_id, a.port
         FROM servers s
         LEFT JOIN allocations a ON a.id = s.allocation_id
         WHERE s.subdomain IS NOT NULL AND TRIM(s.subdomain) != ''
         ORDER BY s.id ASC`
    );

    let synced = 0;
    let failed = 0;
    for (const s of servers) {
        const label = String(s.subdomain || '').trim();
        if (!label) continue;
        const r = await syncCloudflareSrvRecord({
            serverId: Number(s.id),
            label,
            port: Number(s.port || 25565),
            prevRecordId: s.cf_dns_record_id,
            overrideTargetHost: effectiveHost,
            overrideTargetPort: effectivePort,
            resolvedZoneId: zoneRes.zoneId,
        });
        if (r.synced) synced++;
        else {
            failed++;
            if (r.error && errors.length < 5) errors.push(`${label}.${baseDomain}: ${r.error}`);
        }
    }

    const effectiveTarget = effectivePort ? `${effectiveHost}:${effectivePort}` : effectiveHost;
    logger.info('Bulk Cloudflare subdomain DNS sync completed', {
        baseDomain,
        effectiveTarget,
        wildcardSynced,
        total: servers.length,
        synced,
        failed,
    });
    return {
        ok: failed === 0 && (synced > 0 || wildcardSynced || servers.length === 0),
        baseDomain,
        resolvedZoneId: zoneRes.zoneId,
        effectiveTarget,
        wildcardSynced,
        total: servers.length,
        synced,
        failed,
        errors,
    };
}

export async function deleteCloudflareSrvRecord(recordId?: string | null): Promise<void> {
    if (!recordId) return;
    const settings = await getRoutingSettings();
    if (!settings.cfApiToken || !settings.cfZoneId) return;
    try {
        await fetch(
            `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(settings.cfZoneId)}/dns_records/${encodeURIComponent(recordId)}`,
            {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${settings.cfApiToken}` },
                signal: AbortSignal.timeout(6000),
            }
        );
    } catch {
        // non-fatal
    }
}

export function looksLikeCloudflareProxyIp(ip: string): boolean {
    return /^(104\.(1[6-9]|2[0-9]|3[01])\.|172\.6[4-9]\.|172\.7[01]\.|162\.15[89]\.|188\.114\.|190\.93\.|197\.234\.|198\.41\.)/.test(
        ip
    );
}

export interface DnsVerifyResult {
    hostname: string;
    resolved: boolean;
    ready: boolean;
    status: 'ok' | 'warning' | 'missing';
    summary: string;
    srv: Array<{ name: string; port: number; priority: number; weight: number }>;
    cname: string[];
    a: string[];
    records: {
        a: string[];
        aaaa: string[];
        cname: string[];
        srv: Array<{ name: string; port: number; priority: number; weight: number }>;
    };
    cloudflareProxiedWarning: boolean;
    cloudflareProxied: boolean;
    matchesExpectedTarget?: boolean;
    hints: string[];
}

export async function verifyDomainDns(
    hostname: string,
    expectedPort?: number,
    expectedTargets?: string[]
): Promise<DnsVerifyResult> {
    const clean = extractHostOnly(hostname);
    if (!clean) {
        return {
            hostname: '',
            resolved: false,
            ready: false,
            status: 'missing',
            summary: 'No hostname provided.',
            srv: [],
            cname: [],
            a: [],
            records: { a: [], aaaa: [], cname: [], srv: [] },
            cloudflareProxiedWarning: false,
            cloudflareProxied: false,
            hints: ['Enter a domain name like play.yourdomain.com and click Verify DNS.'],
        };
    }

    const [srvRes, cnameRes, aRes, aaaaRes] = await Promise.allSettled([
        dns.resolveSrv(`_minecraft._tcp.${clean}`),
        dns.resolveCname(clean),
        dns.resolve4(clean),
        dns.resolve6(clean),
    ]);

    const srv = srvRes.status === 'fulfilled' ? srvRes.value : [];
    const cname = cnameRes.status === 'fulfilled' ? cnameRes.value : [];
    const a = aRes.status === 'fulfilled' ? aRes.value : [];
    const aaaa = aaaaRes.status === 'fulfilled' ? aaaaRes.value : [];
    const records = { a, aaaa, cname, srv };

    const cleanExpected = (expectedTargets || [])
        .map((t) => extractHostOnly(t).replace(/\.$/, ''))
        .filter(Boolean);

    // Also inspect target IP of SRV record if present
    let srvProxied = false;
    let srvTargetIps: string[] = [];
    if (srv.length > 0) {
        try {
            srvTargetIps = await dns.resolve4(srv[0].name);
            srvProxied = srvTargetIps.some(looksLikeCloudflareProxyIp);
        } catch {
            // ignore
        }
    }

    const directProxied = a.some(looksLikeCloudflareProxyIp);
    const cloudflareProxiedWarning = srv.length > 0 ? srvProxied : directProxied;

    let matchesExpectedTarget: boolean | undefined;
    if (cleanExpected.length > 0 && (srv.length > 0 || cname.length > 0 || a.length > 0)) {
        const resolvedHosts = new Set([
            ...a,
            ...srvTargetIps,
            ...cname.map((c) => c.toLowerCase().replace(/\.$/, '')),
            ...srv.map((s) => s.name.toLowerCase().replace(/\.$/, '')),
        ]);
        matchesExpectedTarget = cleanExpected.some((exp) => resolvedHosts.has(exp));
        if (!matchesExpectedTarget) {
            // Try resolving expected hostname targets to IPv4 for transitive match
            for (const exp of cleanExpected) {
                if (/^\d{1,3}(\.\d{1,3}){3}$/.test(exp)) continue;
                try {
                    const expIps = await dns.resolve4(exp);
                    if (expIps.some((ip) => resolvedHosts.has(ip))) {
                        matchesExpectedTarget = true;
                        break;
                    }
                } catch {}
            }
        }
    }

    if (srv.length > 0) {
        const first = srv[0];
        if (srvProxied) {
            return {
                hostname: clean,
                resolved: true,
                ready: false,
                status: 'warning',
                summary: `SRV points to ${first.name}:${first.port}, BUT Cloudflare Orange Cloud proxy is ON!`,
                srv,
                cname,
                a,
                records,
                cloudflareProxiedWarning: true,
                cloudflareProxied: true,
                matchesExpectedTarget,
                hints: [
                    `Switch the DNS target "${first.name}" from Orange Cloud to Grey Cloud (DNS Only) in Cloudflare — otherwise Minecraft players cannot join.`,
                ],
            };
        }
        if (matchesExpectedTarget === false && cleanExpected.length > 0) {
            return {
                hostname: clean,
                resolved: true,
                ready: false,
                status: 'warning',
                summary: `SRV currently points to ${first.name}:${first.port}, which does not match the current active target (${cleanExpected[0]}).`,
                srv,
                cname,
                a,
                records,
                cloudflareProxiedWarning: false,
                cloudflareProxied: false,
                matchesExpectedTarget: false,
                hints: [
                    `The panel's active domain/IP was updated. Point your DNS target to "${cleanExpected[0]}" so players reach the new address.`,
                ],
            };
        }
        return {
            hostname: clean,
            resolved: true,
            ready: true,
            status: 'ok',
            summary: `Ready! Minecraft SRV record routes ${clean} → ${first.name}:${first.port}.`,
            srv,
            cname,
            a,
            records,
            cloudflareProxiedWarning: false,
            cloudflareProxied: false,
            matchesExpectedTarget,
            hints: [],
        };
    }

    if (cname.length > 0 || a.length > 0) {
        const targetLabel = cname.length > 0 ? `CNAME → ${cname[0]}` : `A → ${a[0]}`;
        if (directProxied) {
            return {
                hostname: clean,
                resolved: true,
                ready: false,
                status: 'warning',
                summary: `${targetLabel} detected, BUT Cloudflare Orange Proxy is ON!`,
                srv,
                cname,
                a,
                records,
                cloudflareProxiedWarning: true,
                cloudflareProxied: true,
                matchesExpectedTarget,
                hints: [
                    'Free Cloudflare Orange Cloud only proxies website HTTP traffic and blocks Minecraft TCP. Click the orange cloud to make it Grey (DNS Only).',
                ],
            };
        }
        if (matchesExpectedTarget === false && cleanExpected.length > 0) {
            return {
                hostname: clean,
                resolved: true,
                ready: false,
                status: 'warning',
                summary: `${targetLabel} found, but it does not match the panel's current active target (${cleanExpected[0]}).`,
                srv,
                cname,
                a,
                records,
                cloudflareProxiedWarning: false,
                cloudflareProxied: false,
                matchesExpectedTarget: false,
                hints: [
                    `Update your ${cname.length > 0 ? 'CNAME' : 'A'} record to point to "${cleanExpected[0]}" (copied from the Auto-Synced Target box below).`,
                ],
            };
        }
        const hints: string[] = [];
        if (expectedPort && expectedPort !== 25565) {
            hints.push(`Server port is ${expectedPort}: add the SRV record shown below so players don't need to type ":${expectedPort}".`);
        }
        return {
            hostname: clean,
            resolved: true,
            ready: true,
            status: 'ok',
            summary: `DNS active! ${targetLabel}.`,
            srv,
            cname,
            a,
            records,
            cloudflareProxiedWarning: false,
            cloudflareProxied: false,
            matchesExpectedTarget,
            hints,
        };
    }

    return {
        hostname: clean,
        resolved: false,
        ready: false,
        status: 'missing',
        summary: `No DNS record found yet for "${clean}".`,
        srv,
        cname,
        a,
        records,
        cloudflareProxiedWarning: false,
        cloudflareProxied: false,
        hints: [
            cleanExpected[0]
                ? `Add a CNAME or A record pointing "${clean}" → "${cleanExpected[0]}" with Cloudflare Proxy OFF (Grey Cloud).`
                : 'Add the A / CNAME / SRV record shown in the setup guide below with Cloudflare Proxy OFF (Grey Cloud).',
            'DNS propagation usually takes 1–5 minutes, then click Verify DNS again.',
        ],
    };
}
