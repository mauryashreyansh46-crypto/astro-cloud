import fs from 'node:fs';
import path from 'node:path';
import { Request, Response, Router } from 'express';
import { config } from '../config/index';
import { db } from '../database/connection';
import { ensureCsrfCookie } from '../middleware/auth';
import { safeJsonForHtml } from '../utils/crypto';
import { toIso } from './transformers';

const router = Router();

const MAX_LOCALE_CACHE = 200;
const localeCache = new Map<string, unknown>();
const SETTINGS_CACHE_TTL_MS = 3_000;
let settingsCache: {
    at: number;
    name: string;
    locale: string;
    logo: string;
    tagline: string;
    consolePrefix: string;
    supportUrl: string;
    defaultTheme: string;
    registrationEnabled: boolean;
    approvalRequired: boolean;
} | null = null;

export function invalidateSiteSettingsCache(): void {
    settingsCache = null;
}

async function getSiteSettings() {
    const now = Date.now();
    if (settingsCache && now - settingsCache.at < SETTINGS_CACHE_TTL_MS) {
        return settingsCache;
    }
    const rows = await db.query<{ key: string; value: string }>(
        "SELECT `key`, value FROM settings WHERE `key` IN ('settings:app:name', 'settings:app:locale', 'settings:app:logo', 'settings:app:tagline', 'settings:app:console_prefix', 'settings:app:support_url', 'settings:app:default_theme', 'settings:auth:registration_enabled', 'settings:auth:approval_required')"
    );
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const name = (map.get('settings:app:name') || '').trim() || config.appName;
    const rawPrefix = (map.get('settings:app:console_prefix') || '').trim();
    const consolePrefix = (rawPrefix || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'panel';
    settingsCache = {
        at: now,
        name,
        locale: map.get('settings:app:locale') || 'en',
        logo: map.get('settings:app:logo') || '',
        tagline: (map.get('settings:app:tagline') || '').trim() || 'Minecraft Control Panel',
        consolePrefix,
        supportUrl: (map.get('settings:app:support_url') || '').trim(),
        defaultTheme: (map.get('settings:app:default_theme') || '').trim() || 'aurora-borealis',
        registrationEnabled: map.get('settings:auth:registration_enabled') !== 'false',
        approvalRequired: map.get('settings:auth:approval_required') === 'true',
    };
    return settingsCache;
}

router.get('/locales/locale.json', (req: Request, res: Response) => {
    const locales = String(req.query.locale || 'en')
        .split(/[\s,+]+/)
        .filter(Boolean)
        .slice(0, 5);
    const namespaces = String(req.query.namespace || 'strings')
        .split(/[\s,+]+/)
        .filter(Boolean)
        .slice(0, 12);

    const localesRoot = path.resolve(config.paths.frontendLocalesDir);
    const response: Record<string, Record<string, unknown>> = Object.create(null);

    for (const loc of locales) {
        if (!/^[a-zA-Z0-9_-]{1,16}$/.test(loc)) continue;
        response[loc] = Object.create(null);
        for (const ns of namespaces) {
            if (!/^[a-zA-Z0-9_/-]{1,64}$/.test(ns) || ns.includes('..')) {
                response[loc][ns] = {};
                continue;
            }
            const cacheKey = `${loc}:${ns}`;
            if (localeCache.has(cacheKey)) {
                response[loc][ns] = localeCache.get(cacheKey);
                continue;
            }
            const filePath = path.resolve(localesRoot, loc, `${ns}.json`);
            if (!filePath.startsWith(localesRoot + path.sep) || !fs.existsSync(filePath)) {
                // Do not cache misses so attackers cannot fill memory with random query strings
                response[loc][ns] = {};
                continue;
            }
            let parsed: unknown = {};
            try {
                parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            } catch {
                parsed = {};
            }
            if (localeCache.size >= MAX_LOCALE_CACHE) {
                const oldestKey = localeCache.keys().next().value;
                if (oldestKey) localeCache.delete(oldestKey);
            }
            localeCache.set(cacheKey, parsed);
            response[loc][ns] = parsed;
        }
    }

    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    res.json(response);
});

function getBundleVersion(): string {
    try {
        const jsStat = fs.statSync(path.join(config.paths.frontendPublicDir, 'astro', 'astro-cloud.js'));
        return `${config.appVersion}-${Math.floor(jsStat.mtimeMs / 1000)}`;
    } catch {
        return config.appVersion;
    }
}

async function renderSpa(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Cookie');

    const csrfToken = ensureCsrfCookie(req, res);
    const isAuthRoute = req.path.startsWith('/auth');

    if (!req.user && !isAuthRoute) {
        res.redirect(302, '/auth/login');
        return;
    }

    if (req.user && isAuthRoute && req.path !== '/auth/logout') {
        res.redirect(302, '/');
        return;
    }

    const siteSettings = await getSiteSettings();

    const userData = req.user
        ? {
              uuid: req.user.uuid,
              identifier: req.user.uuid,
              username: req.user.username,
              email: req.user.email,
              name_first: req.user.name_first,
              name_last: req.user.name_last,
              language: req.user.language || 'en',
              root_admin: Boolean(req.user.root_admin),
              super_admin: Boolean(req.user.super_admin),
              use_totp: Boolean(req.user.use_totp),
              theme_preference: req.user.theme_preference || 'aurora-borealis',
              created_at: toIso(req.user.created_at),
              updated_at: toIso(req.user.updated_at),
          }
        : null;

    const siteConfiguration = {
        name: siteSettings.name,
        logo: siteSettings.logo,
        tagline: siteSettings.tagline,
        consolePrefix: siteSettings.consolePrefix,
        supportUrl: siteSettings.supportUrl,
        defaultTheme: siteSettings.defaultTheme,
        locale: siteSettings.locale,
        version: config.appVersion,
        registration_enabled: siteSettings.registrationEnabled,
        approval_required: siteSettings.approvalRequired,
        recaptcha: {
            enabled: false,
            siteKey: '',
        },
    };

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline');
    res.render('wrapper', {
        appName: siteSettings.name,
        csrfToken,
        userData,
        siteConfiguration,
        safeJson: safeJsonForHtml,
        isAuthRoute,
        mainBundleSrc: '/astro/astro-cloud.js',
        assetVersion: getBundleVersion(),
    });
}

router.get('/auth*', renderSpa);
router.get('/account*', renderSpa);
router.get('/server*', renderSpa);
router.get('/admin*', renderSpa);
router.get('/', renderSpa);

export default router;
