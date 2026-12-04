import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { db } from '../database/connection';
import { logger } from '../utils/logger';
import {
    extractHostOnly,
    formatSubdomainFqdn,
    getRoutingSettings,
    invalidateRoutingSettingsCache,
    looksLikeCloudflareProxyIp,
    saveRoutingSetting,
    syncCloudflareSrvRecord,
    validateCustomDomain,
} from './subdomains';

export interface PlayDomainRow {
    id: number;
    domain: string;
    label: string | null;
    target_host: string;
    verify_token: string;
    status: 'pending' | 'dns_warning' | 'verified';
    is_active: number | boolean;
    txt_verified: number | boolean;
    wildcard_verified: number | boolean;
    last_checked_at: string | null;
    last_check_summary: string | null;
    created_by: number | null;
    created_at: string;
    updated_at: string;
}

export interface PlayDomainDnsRecord {
    purpose: 'wildcard' | 'root' | 'verify';
    required: boolean;
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    fqdn: string;
    value: string;
    ttl: string;
    proxy: string;
    description: string;
}

export interface PlayDomainDto {
    id: number;
    domain: string;
    label: string | null;
    target_host: string;
    verify_token?: string;
    status: 'pending' | 'dns_warning' | 'verified';
    is_active: boolean;
    txt_verified: boolean;
    wildcard_verified: boolean;
    last_checked_at: string | null;
    last_check_summary: string | null;
    created_at: string;
    updated_at: string;
    dns_records: PlayDomainDnsRecord[];
}

export interface PlayDomainVerifyResponse {
    domain: PlayDomainDto;
    status: 'pending' | 'dns_warning' | 'verified';
    txt_verified: boolean;
    wildcard_verified: boolean;
    root_verified: boolean;
    target_matched: boolean;
    cloudflare_proxied: boolean;
    records: {
        txt: string[];
        wildcard_a: string[];
        wildcard_cname: string[];
        root_a: string[];
        root_cname: string[];
    };
    summary: string;
    hints: string[];
}

const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

export function isValidIpv4(raw: string): boolean {
    if (!IPV4_RE.test(raw)) return false;
    return raw.split('.').every((oct) => {
        const n = Number(oct);
        return Number.isInteger(n) && n >= 0 && n <= 255;
    });
}

export function normalizeTargetHost(raw?: string | null): string {
    const cleaned = extractHostOnly(raw);
    if (!cleaned) return '';
    if (isValidIpv4(cleaned)) return cleaned;
    const v = validateCustomDomain(cleaned);
    return v.valid ? v.domain : cleaned;
}

export function generateVerifyToken(): string {
    return `astro-verify=${crypto.randomBytes(12).toString('hex')}`;
}

export function buildDomainDnsInstructions(
    domain: string,
    targetHost: string,
    verifyToken: string,
    fallbackTarget?: string
): PlayDomainDnsRecord[] {
    const effectiveTarget = (targetHost || fallbackTarget || '').trim() || 'YOUR_VPS_PUBLIC_IP';
    const isIp = isValidIpv4(effectiveTarget) || effectiveTarget === 'YOUR_VPS_PUBLIC_IP';
    const recType: 'A' | 'CNAME' = isIp ? 'A' : 'CNAME';

    return [
        {
            purpose: 'verify',
            required: true,
            type: 'TXT',
            name: '_astro-verify',
            fqdn: `_astro-verify.${domain}`,
            value: verifyToken,
            ttl: 'Auto / 300s',
            proxy: 'DNS Only',
            description: 'Proves you own this domain (paste exact value to connect it in the panel).',
        },
        {
            purpose: 'wildcard',
            required: true,
            type: recType,
            name: '*',
            fqdn: `*.${domain}`,
            value: effectiveTarget,
            ttl: 'Auto / 300s',
            proxy: 'OFF — Grey Cloud (DNS Only)',
            description: `Routes every server subdomain (e.g. hellsmp.${domain}) to your VPS.`,
        },
        {
            purpose: 'root',
            required: false,
            type: recType,
            name: '@',
            fqdn: domain,
            value: effectiveTarget,
            ttl: 'Auto / 300s',
            proxy: 'OFF — Grey Cloud (DNS Only)',
            description: 'Optional root target so custom domain CNAMEs or root pings resolve cleanly.',
        },
    ];
}

function toDto(row: PlayDomainRow, fallbackTarget: string, includeToken: boolean): PlayDomainDto {
    const token = String(row.verify_token || '');
    return {
        id: Number(row.id),
        domain: String(row.domain).toLowerCase(),
        label: row.label || null,
        target_host: String(row.target_host || ''),
        ...(includeToken ? { verify_token: token } : {}),
        status: (row.status as any) || 'pending',
        is_active: Boolean(row.is_active),
        txt_verified: Boolean(row.txt_verified),
        wildcard_verified: Boolean(row.wildcard_verified),
        last_checked_at: row.last_checked_at || null,
        last_check_summary: row.last_check_summary || null,
        created_at: String(row.created_at || ''),
        updated_at: String(row.updated_at || ''),
        dns_records: includeToken
            ? buildDomainDnsInstructions(String(row.domain).toLowerCase(), String(row.target_host || ''), token, fallbackTarget)
            : [],
    };
}

let cachedKnownDomains: { at: number; domains: string[] } | null = null;

export function invalidatePlayDomainsCache(): void {
    cachedKnownDomains = null;
}

/**
 * Returns every saved play domain (active + backup/previous) so the built-in
 * Minecraft TCP router seamlessly keeps old bookmarks working across switches.
 */
export async function getAllKnownPlayDomainNames(): Promise<string[]> {
    const now = Date.now();
    if (cachedKnownDomains && now - cachedKnownDomains.at < 5_000) {
        return cachedKnownDomains.domains;
    }
    try {
        const rows = await db.query<{ domain: string }>('SELECT domain FROM play_domains ORDER BY is_active DESC, id ASC');
        const list = rows.map((r) => String(r.domain || '').trim().toLowerCase()).filter(Boolean);
        cachedKnownDomains = { at: now, domains: list };
        return list;
    } catch {
        return [];
    }
}

/**
 * Idempotently seeds the initial active Play Domain from existing panel settings /
 * host header when the `play_domains` table is empty (zero-data-loss upgrade).
 */
export async function ensureInitialPlayDomain(reqHost?: string | null): Promise<void> {
    try {
        const countRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM play_domains');
        if (Number(countRow?.cnt || 0) > 0) return;

        const routing = await getRoutingSettings(true, reqHost);
        const initial = (routing.baseDomain || '').trim().toLowerCase();
        if (!initial) return;
        const v = validateCustomDomain(initial);
        if (!v.valid) return;

        await db.execute(
            `INSERT INTO play_domains (domain, label, target_host, verify_token, status, is_active, txt_verified, wildcard_verified, last_check_summary)
             VALUES (?, ?, ?, ?, 'verified', 1, 0, 1, ?)`,
            [
                v.domain,
                'Default Panel Domain',
                routing.targetHost || '',
                generateVerifyToken(),
                'Auto-imported from existing panel domain.',
            ]
        );
        invalidatePlayDomainsCache();
        logger.info('Seeded initial active play domain', { domain: v.domain });
    } catch {
        // Table may not exist yet or race with unique constraint — safe to ignore
    }
}

export async function getActivePlayDomainMeta(): Promise<{
    domain: string | null;
    label: string | null;
    target_host: string | null;
    status: string | null;
    previous_domain: string | null;
    switched_at: string | null;
}> {
    try {
        const [active, metaRows] = await Promise.all([
            db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE is_active = 1 LIMIT 1'),
            db.query<{ key: string; value: string }>(
                `SELECT \`key\`, value FROM settings WHERE \`key\` IN ('settings:network:previous_domain', 'settings:network:domain_switched_at')`
            ),
        ]);
        const meta: Record<string, string> = {};
        for (const r of metaRows) meta[r.key] = String(r.value || '');
        return {
            domain: active ? String(active.domain).toLowerCase() : null,
            label: active?.label || null,
            target_host: active?.target_host || null,
            status: active?.status || null,
            previous_domain: meta['settings:network:previous_domain'] || null,
            switched_at: meta['settings:network:domain_switched_at'] || null,
        };
    } catch {
        return {
            domain: null,
            label: null,
            target_host: null,
            status: null,
            previous_domain: null,
            switched_at: null,
        };
    }
}

/**
 * Computes the canonical target for a server's user-attached custom domain.
 * Prefers the server's active subdomain FQDN (auto-updating CNAME chain) when
 * a play domain is active, falling back to the raw active target IP/host.
 */
export function computeServerCustomDomainTarget(
    subdomain: string | null | undefined,
    activeDomain: string | null | undefined,
    targetHost: string | null | undefined
): string | null {
    const fqdn = formatSubdomainFqdn(subdomain, activeDomain);
    if (fqdn && fqdn.includes('.')) return fqdn;
    const cleanTarget = extractHostOnly(targetHost);
    return cleanTarget || null;
}

/**
 * Propagates an active Play Domain / Target Host change to EVERY server in the
 * database that has a user `custom_domain`, updating `custom_domain_target` &
 * timestamp automatically, plus optionally re-syncing Cloudflare SRV records.
 */
export async function syncAllCustomDomainTargets(
    newDomain: string,
    newTargetHost: string
): Promise<{
    totalServers: number;
    updatedCustomDomains: number;
    affectedServers: Array<{ id: number; name: string; custom_domain: string; new_target: string }>;
}> {
    const servers = await db.query<any>(
        `SELECT s.id, s.name, s.subdomain, s.custom_domain, s.cf_dns_record_id,
                COALESCE(a.port, 25565) AS port
         FROM servers s
         LEFT JOIN allocations a ON a.id = s.allocation_id`
    );
    const affected: Array<{ id: number; name: string; custom_domain: string; new_target: string }> = [];
    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');

    for (const s of servers) {
        if (s.custom_domain && String(s.custom_domain).trim() !== '') {
            const newTarget = computeServerCustomDomainTarget(s.subdomain, newDomain, newTargetHost) || newDomain;
            await db.execute(
                'UPDATE servers SET custom_domain_target = ?, custom_domain_target_updated_at = ? WHERE id = ?',
                [newTarget, nowIso, s.id]
            );
            affected.push({
                id: Number(s.id),
                name: String(s.name),
                custom_domain: String(s.custom_domain),
                new_target: newTarget,
            });
        }
        // Trigger non-blocking Cloudflare SRV re-sync if CF credentials are configured
        if (s.subdomain) {
            void syncCloudflareSrvRecord({
                serverId: Number(s.id),
                label: String(s.subdomain),
                port: Number(s.port || 25565),
                prevRecordId: s.cf_dns_record_id || null,
                overrideTargetHost: newTargetHost || undefined,
            }).catch(() => {});
        }
    }

    return {
        totalServers: servers.length,
        updatedCustomDomains: affected.length,
        affectedServers: affected,
    };
}

export async function listPlayDomains(
    reqHost?: string | null,
    includeSecrets = false
): Promise<{
    domains: PlayDomainDto[];
    activeDomain: string | null;
    activeTargetHost: string | null;
    previousDomain: string | null;
    switchedAt: string | null;
    stats: { totalServers: number; customDomainServers: number };
}> {
    await ensureInitialPlayDomain(reqHost);
    const [rows, routing, meta, totalRow, customRow] = await Promise.all([
        db.query<PlayDomainRow>('SELECT * FROM play_domains ORDER BY is_active DESC, id ASC'),
        getRoutingSettings(false, reqHost),
        getActivePlayDomainMeta(),
        db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM servers'),
        db.queryOne<{ cnt: number }>(
            "SELECT COUNT(*) AS cnt FROM servers WHERE custom_domain IS NOT NULL AND TRIM(custom_domain) != ''"
        ),
    ]);

    const dtos = rows.map((r) => toDto(r, routing.targetHost, includeSecrets));
    const active = dtos.find((d) => d.is_active);
    return {
        domains: dtos,
        activeDomain: active?.domain || routing.baseDomain || null,
        activeTargetHost: active?.target_host || routing.targetHost || null,
        previousDomain: meta.previous_domain,
        switchedAt: meta.switched_at,
        stats: {
            totalServers: Number(totalRow?.cnt || 0),
            customDomainServers: Number(customRow?.cnt || 0),
        },
    };
}

export async function addPlayDomain(opts: {
    domain: string;
    label?: string;
    targetHost?: string;
    userId?: number;
    reqHost?: string | null;
}): Promise<{ ok: true; domain: PlayDomainDto } | { ok: false; status: number; error: string }> {
    await ensureInitialPlayDomain(opts.reqHost);
    const check = validateCustomDomain(opts.domain);
    if (!check.valid) {
        return {
            ok: false,
            status: 422,
            error: check.error || 'Enter a valid domain name (e.g. myhost.gg or play.example.com).',
        };
    }

    const existing = await db.queryOne<{ id: number }>(
        'SELECT id FROM play_domains WHERE LOWER(domain) = LOWER(?) LIMIT 1',
        [check.domain]
    );
    if (existing) {
        return {
            ok: false,
            status: 409,
            error: `Domain "${check.domain}" is already added in your domain list.`,
        };
    }

    const routing = await getRoutingSettings(false, opts.reqHost);
    const cleanTarget = normalizeTargetHost(opts.targetHost || routing.targetHost || '');
    const cleanLabel = opts.label ? String(opts.label).trim().slice(0, 80) || null : null;
    const token = generateVerifyToken();

    const countRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM play_domains');
    const makeActive = Number(countRow?.cnt || 0) === 0 ? 1 : 0;

    const ins = await db.execute(
        `INSERT INTO play_domains (domain, label, target_host, verify_token, status, is_active, created_by)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
        [check.domain, cleanLabel, cleanTarget, token, makeActive, opts.userId || null]
    );

    if (makeActive) {
        await saveRoutingSetting('settings:network:base_domain', check.domain);
        if (cleanTarget) await saveRoutingSetting('settings:network:target_host', cleanTarget);
        invalidateRoutingSettingsCache();
    }
    invalidatePlayDomainsCache();

    const created = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [ins.insertId]);
    return { ok: true, domain: toDto(created!, routing.targetHost, true) };
}

export async function updatePlayDomain(
    id: number,
    opts: { label?: string; targetHost?: string }
): Promise<
    | { ok: true; domain: PlayDomainDto; syncedCustomDomains: number }
    | { ok: false; status: number; error: string }
> {
    const existing = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    if (!existing) return { ok: false, status: 404, error: 'Domain not found.' };

    const nextLabel = opts.label !== undefined ? String(opts.label).trim().slice(0, 80) || null : existing.label;
    const nextTarget =
        opts.targetHost !== undefined ? normalizeTargetHost(opts.targetHost) : String(existing.target_host || '');

    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await db.execute('UPDATE play_domains SET label = ?, target_host = ?, updated_at = ? WHERE id = ?', [
        nextLabel,
        nextTarget,
        nowIso,
        id,
    ]);

    let syncedCustomDomains = 0;
    if (Boolean(existing.is_active) && opts.targetHost !== undefined) {
        await saveRoutingSetting('settings:network:target_host', nextTarget);
        invalidateRoutingSettingsCache();
        const syncRes = await syncAllCustomDomainTargets(String(existing.domain).toLowerCase(), nextTarget);
        syncedCustomDomains = syncRes.updatedCustomDomains;
    }

    invalidatePlayDomainsCache();
    const updated = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    const routing = await getRoutingSettings(true);
    return {
        ok: true,
        domain: toDto(updated!, routing.targetHost, true),
        syncedCustomDomains,
    };
}

export async function verifyPlayDomainDns(
    id: number
): Promise<{ ok: true; result: PlayDomainVerifyResponse } | { ok: false; status: number; error: string }> {
    const row = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    if (!row) return { ok: false, status: 404, error: 'Domain not found.' };

    const domain = String(row.domain).toLowerCase();
    const expectedToken = String(row.verify_token || '').trim();
    const routing = await getRoutingSettings();
    const expectedTarget = (row.target_host || routing.targetHost || '').trim().toLowerCase();

    // Probe a random label under the domain to check wildcard `*.domain` DNS
    const probeHost = `astro-probe-${crypto.randomBytes(3).toString('hex')}.${domain}`;

    const [txtRes, wildARes, wildCnameRes, rootARes, rootCnameRes] = await Promise.allSettled([
        dns.resolveTxt(`_astro-verify.${domain}`),
        dns.resolve4(probeHost),
        dns.resolveCname(probeHost),
        dns.resolve4(domain),
        dns.resolveCname(domain),
    ]);

    const txt = txtRes.status === 'fulfilled' ? txtRes.value.map((chunks) => chunks.join('').trim()) : [];
    const wildcardA = wildARes.status === 'fulfilled' ? wildARes.value : [];
    const wildcardCname = wildCnameRes.status === 'fulfilled' ? wildCnameRes.value : [];
    const rootA = rootARes.status === 'fulfilled' ? rootARes.value : [];
    const rootCname = rootCnameRes.status === 'fulfilled' ? rootCnameRes.value : [];

    const txtVerified = Boolean(expectedToken && txt.some((t) => t === expectedToken || t.includes(expectedToken)));
    const wildcardHasRecord = wildcardA.length > 0 || wildcardCname.length > 0;
    const rootHasRecord = rootA.length > 0 || rootCname.length > 0;
    const cloudflareProxied = [...wildcardA, ...rootA].some(looksLikeCloudflareProxyIp);

    let targetMatched = true;
    if (expectedTarget && (wildcardHasRecord || rootHasRecord)) {
        if (isValidIpv4(expectedTarget)) {
            targetMatched = wildcardA.includes(expectedTarget) || rootA.includes(expectedTarget);
        } else {
            const norm = expectedTarget.replace(/\.$/, '');
            const cnames = [...wildcardCname, ...rootCname].map((c) => c.toLowerCase().replace(/\.$/, ''));
            targetMatched = cnames.includes(norm);
            if (!targetMatched) {
                try {
                    const targetIps = await dns.resolve4(norm);
                    targetMatched = [...wildcardA, ...rootA].some((ip) => targetIps.includes(ip));
                } catch {
                    targetMatched = false;
                }
            }
        }
    }

    const hints: string[] = [];
    let status: 'pending' | 'dns_warning' | 'verified' = 'pending';
    let summary = '';

    if (cloudflareProxied) {
        status = 'dns_warning';
        summary = `Cloudflare Orange Cloud proxy detected on ${domain}! Turn Proxy OFF (Grey Cloud / DNS Only) so Minecraft TCP works.`;
        hints.push('In Cloudflare DNS, click the orange cloud next to `*` and `@` to switch them to Grey Cloud (DNS Only).');
    } else if (txtVerified && wildcardHasRecord && targetMatched) {
        status = 'verified';
        summary = `Fully verified & connected! TXT ownership & wildcard *.${domain} DNS are ready.`;
    } else if (txtVerified && !wildcardHasRecord) {
        status = 'dns_warning';
        summary = `Ownership TXT verified! Now add the wildcard \`*\` record so server subdomains (hellsmp.${domain}) work.`;
        hints.push(`Add ${isValidIpv4(expectedTarget || '0.0.0.0') ? 'A' : 'CNAME'} record: Name "*" → Value "${expectedTarget || 'YOUR_VPS_PUBLIC_IP'}" (Grey Cloud / DNS Only).`);
    } else if (wildcardHasRecord && targetMatched) {
        status = 'verified';
        summary = `Wildcard *.${domain} DNS is active and matches your target (${expectedTarget || wildcardA[0] || wildcardCname[0]})!`;
        if (!txtVerified) {
            hints.push(`Optional: add TXT "_astro-verify" → "${expectedToken}" to lock ownership verification too.`);
        }
    } else if (wildcardHasRecord && !targetMatched) {
        status = 'dns_warning';
        summary = `Wildcard *.${domain} resolves to ${wildcardA[0] || wildcardCname[0]}, which differs from target "${expectedTarget}".`;
        hints.push(`Update your "*" DNS record to point to "${expectedTarget}", or edit this domain's Target IP to match.`);
    } else if (rootHasRecord && targetMatched) {
        status = 'dns_warning';
        summary = `Root ${domain} resolves, but wildcard *.${domain} was not found yet.`;
        hints.push(`Add a wildcard "*" record pointing to "${expectedTarget || rootA[0]}" so automatic subdomains work.`);
    } else {
        status = 'pending';
        summary = `Waiting for DNS propagation on ${domain}. Add the TXT and wildcard "*" records shown below, wait 1–5 minutes, then click Verify again.`;
        hints.push(`1. Add TXT record "_astro-verify" → "${expectedToken}".`);
        hints.push(`2. Add wildcard "*" record → "${expectedTarget || 'YOUR_VPS_PUBLIC_IP'}" (Proxy OFF / Grey Cloud).`);
    }

    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await db.execute(
        `UPDATE play_domains
         SET status = ?, txt_verified = ?, wildcard_verified = ?, last_checked_at = ?, last_check_summary = ?, updated_at = ?
         WHERE id = ?`,
        [status, txtVerified ? 1 : 0, wildcardHasRecord && !cloudflareProxied ? 1 : 0, nowIso, summary, nowIso, id]
    );

    const updated = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    return {
        ok: true,
        result: {
            domain: toDto(updated!, routing.targetHost, true),
            status,
            txt_verified: txtVerified,
            wildcard_verified: wildcardHasRecord && !cloudflareProxied,
            root_verified: rootHasRecord && !cloudflareProxied,
            target_matched: targetMatched,
            cloudflare_proxied: cloudflareProxied,
            records: {
                txt,
                wildcard_a: wildcardA,
                wildcard_cname: wildcardCname,
                root_a: rootA,
                root_cname: rootCname,
            },
            summary,
            hints,
        },
    };
}

export async function activatePlayDomain(
    id: number
): Promise<
    | {
          ok: true;
          domain: PlayDomainDto;
          previousDomain: string | null;
          totalServers: number;
          updatedCustomDomains: number;
          affectedServers: Array<{ id: number; name: string; custom_domain: string; new_target: string }>;
      }
    | { ok: false; status: number; error: string }
> {
    const row = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    if (!row) return { ok: false, status: 404, error: 'Domain not found.' };

    const prevRouting = await getRoutingSettings(true);
    const prevActiveRow = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE is_active = 1 LIMIT 1');
    const previousDomain = prevActiveRow
        ? String(prevActiveRow.domain).toLowerCase()
        : prevRouting.baseDomain || null;

    const newDomain = String(row.domain).toLowerCase();
    const newTargetHost = String(row.target_host || prevRouting.targetHost || '').trim();
    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');

    await db.execute('UPDATE play_domains SET is_active = 0');
    await db.execute('UPDATE play_domains SET is_active = 1, updated_at = ? WHERE id = ?', [nowIso, id]);

    await saveRoutingSetting('settings:network:base_domain', newDomain);
    if (row.target_host && row.target_host.trim()) {
        await saveRoutingSetting('settings:network:target_host', row.target_host.trim());
    }
    if (previousDomain && previousDomain !== newDomain) {
        await saveRoutingSetting('settings:network:previous_domain', previousDomain);
        await saveRoutingSetting('settings:network:domain_switched_at', new Date().toISOString());
    }

    invalidateRoutingSettingsCache();
    invalidatePlayDomainsCache();

    // Auto-update custom_domain_target on EVERY server with a user custom domain + optional CF SRV sync
    const syncRes = await syncAllCustomDomainTargets(newDomain, newTargetHost);

    const updated = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    logger.info('Super Admin switched active play domain', {
        previousDomain,
        newDomain,
        newTargetHost: newTargetHost || '(unchanged)',
        totalServers: syncRes.totalServers,
        updatedCustomDomains: syncRes.updatedCustomDomains,
    });

    return {
        ok: true,
        domain: toDto(updated!, newTargetHost, true),
        previousDomain: previousDomain === newDomain ? null : previousDomain,
        totalServers: syncRes.totalServers,
        updatedCustomDomains: syncRes.updatedCustomDomains,
        affectedServers: syncRes.affectedServers,
    };
}

export async function deletePlayDomain(
    id: number
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const row = await db.queryOne<PlayDomainRow>('SELECT * FROM play_domains WHERE id = ?', [id]);
    if (!row) return { ok: false, status: 404, error: 'Domain not found.' };
    if (Boolean(row.is_active)) {
        return {
            ok: false,
            status: 400,
            error: `Cannot delete "${row.domain}" because it is currently ACTIVE. Switch another domain to Active first.`,
        };
    }
    await db.execute('DELETE FROM play_domains WHERE id = ?', [id]);
    invalidatePlayDomainsCache();
    return { ok: true };
}
