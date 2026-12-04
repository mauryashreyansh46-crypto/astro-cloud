import { config } from '../config/index';
import { db } from '../database/connection';

export interface PanelBranding {
    name: string;
    logo: string;
    tagline: string;
    consolePrefix: string;
    supportUrl: string;
    botPanelUrl: string;
    defaultTheme: string;
}

let brandCache: { data: PanelBranding; at: number } | null = null;
const BRAND_CACHE_TTL_MS = 10_000;

export function invalidateBrandCache(): void {
    brandCache = null;
}

export function slugifyBrand(name: string): string {
    const s = String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    return s || 'panel';
}

export function parseHexColor(input?: string | null, fallback = 0x10b981): number {
    if (!input) return fallback;
    const clean = String(input).trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
    const n = Number.parseInt(clean, 16);
    return Number.isFinite(n) ? n : fallback;
}

export function getCachedBrandSync(): PanelBranding {
    if (brandCache) return brandCache.data;
    const fallbackName = config.appName || 'Astro Cloud';
    return {
        name: fallbackName,
        logo: '',
        tagline: 'Minecraft Control Panel',
        consolePrefix: slugifyBrand(fallbackName),
        supportUrl: '',
        botPanelUrl: config.appUrl,
        defaultTheme: 'aurora-borealis',
    };
}

export async function getPanelBrand(forceFresh = false): Promise<PanelBranding> {
    const now = Date.now();
    if (!forceFresh && brandCache && now - brandCache.at < BRAND_CACHE_TTL_MS) {
        return brandCache.data;
    }
    const fallbackName = config.appName || 'Astro Cloud';
    try {
        const rows = await db.query<{ key: string; value: string }>(
            "SELECT `key`, value FROM settings WHERE `key` IN ('settings:app:name','settings:app:logo','settings:app:tagline','settings:app:console_prefix','settings:app:support_url','settings:app:default_theme','settings:bot:panel_url')"
        );
        const map: Record<string, string> = {};
        for (const r of rows) map[r.key] = String(r.value ?? '');
        const name = (map['settings:app:name'] || '').trim() || fallbackName;
        const rawPrefix = (map['settings:app:console_prefix'] || '').trim();
        const data: PanelBranding = {
            name,
            logo: (map['settings:app:logo'] || '').trim(),
            tagline: (map['settings:app:tagline'] || '').trim() || 'Minecraft Control Panel',
            consolePrefix: rawPrefix ? slugifyBrand(rawPrefix) : slugifyBrand(name),
            supportUrl: (map['settings:app:support_url'] || '').trim(),
            botPanelUrl: (map['settings:bot:panel_url'] || '').trim() || config.appUrl,
            defaultTheme: (map['settings:app:default_theme'] || '').trim() || 'aurora-borealis',
        };
        brandCache = { data, at: now };
        return data;
    } catch {
        return getCachedBrandSync();
    }
}
