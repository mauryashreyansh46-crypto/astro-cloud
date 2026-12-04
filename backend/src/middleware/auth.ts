import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { config } from '../config/index';
import { db } from '../database/connection';
import { getUserServerPermissions, hasPermission } from '../auth/permissions';
import { safeEqual } from '../utils/crypto';

export interface AuthUser {
    id: number;
    uuid: string;
    username: string;
    email: string;
    name_first: string;
    name_last: string;
    language: string;
    root_admin: number;
    super_admin?: number;
    use_totp: number;
    totp_secret: string | null;
    account_status?: string;
    theme_preference?: string;
    sfx_enabled?: number;
    sfx_volume?: number;
    created_at: string;
    updated_at: string;
}

declare global {
    namespace Express {
        interface Request {
            user?: AuthUser;
            apiKeyId?: number;
            apiKeyType?: number; // 1 = Client (ptlc_), 2 = Application/Admin (ptla_)
            sessionId?: string;
            server?: any;
            serverPermissions?: string[];
        }
    }
}

export function sha256Hex(input: string): string {
    return crypto.createHash('sha256').update(input).digest('hex');
}

export function formatApiError(status: number, code: string, detail: string) {
    return {
        errors: [
            {
                code,
                status: String(status),
                detail,
            },
        ],
    };
}

export function getClientIp(req: Request): string {
    const raw = String(req.ip || req.socket?.remoteAddress || '127.0.0.1').trim();
    return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function ipMatchesAllowedList(clientIp: string, allowedRaw: unknown): boolean {
    if (!allowedRaw) return true;
    let list: string[] = [];
    if (Array.isArray(allowedRaw)) {
        list = allowedRaw.map((x) => String(x || '').trim()).filter(Boolean);
    } else if (typeof allowedRaw === 'string') {
        const trimmed = allowedRaw.trim();
        if (!trimmed || trimmed === '[]') return true;
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                list = parsed.map((x) => String(x || '').trim()).filter(Boolean);
            }
        } catch {
            list = trimmed.split(/[\s,]+/).filter(Boolean);
        }
    }
    if (list.length === 0) return true;
    const normClient = clientIp.startsWith('::ffff:') ? clientIp.slice(7) : clientIp;
    return list.some((entry) => {
        if (entry === '*' || entry === '0.0.0.0/0') return true;
        const normEntry = entry.startsWith('::ffff:') ? entry.slice(7) : entry;
        if (normEntry === normClient) return true;
        // Support simple prefix wildcard like 192.168.1.*
        if (normEntry.endsWith('*')) {
            return normClient.startsWith(normEntry.slice(0, -1));
        }
        return false;
    });
}

export function getRequestHost(req: Request, fallbackPort = config.port): string {
    const raw =
        String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() ||
        String(req.headers.host || '').split(',')[0].trim();
    // Sanitize Host header to prevent injection into generated bash/URL snippets
    if (raw && /^[a-zA-Z0-9._:-]+$/.test(raw)) return raw;
    return `localhost:${fallbackPort}`;
}

/**
 * Safely converts a SQLite string timestamp ("YYYY-MM-DD HH:MM:SS"), ISO string,
 * or MySQL `Date` object into UTC epoch milliseconds (returns 0 if invalid).
 */
export function parseSqlTimestampMs(val: unknown): number {
    if (!val) return 0;
    if (val instanceof Date) {
        const ms = val.getTime();
        return Number.isNaN(ms) ? 0 : ms;
    }
    if (typeof val === 'number') {
        return Number.isFinite(val) ? val : 0;
    }
    const s = String(val).trim();
    if (!s) return 0;
    const normalized = s.includes('T') ? s : s.replace(' ', 'T') + (s.endsWith('Z') ? '' : 'Z');
    const ms = new Date(normalized).getTime();
    return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Extracts ALL occurrences of a cookie name from the raw `Cookie:` header.
 * Critical for upgrades from v3 (`Partitioned` cookies) to v4 (unpartitioned cookies):
 * Chrome sends both `name=old_dead; name=new_valid`, while `cookie-parser` only keeps the first!
 */
export function getAllCookieValues(req: Request, name: string): string[] {
    const out: string[] = [];
    const raw = req.headers.cookie;
    if (typeof raw === 'string' && raw.length > 0) {
        const prefix = `${name}=`;
        for (const part of raw.split(';')) {
            const trimmed = part.trim();
            if (!trimmed.startsWith(prefix)) continue;
            const valRaw = trimmed.slice(prefix.length).trim();
            if (!valRaw) continue;
            try {
                const decoded = decodeURIComponent(valRaw.replace(/^"|"$/g, ''));
                if (decoded && !out.includes(decoded)) out.push(decoded);
            } catch {
                const plain = valRaw.replace(/^"|"$/g, '');
                if (plain && !out.includes(plain)) out.push(plain);
            }
        }
    }
    const parsed = req.cookies?.[name];
    if (typeof parsed === 'string' && parsed && !out.includes(parsed)) {
        out.push(parsed);
    }
    return out;
}

export function isHttpsRequest(req: Request): boolean {
    if (req.secure) return true;
    const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    if (xfProto.split(',').some((p) => p.trim() === 'https')) return true;
    if (String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on') return true;
    const cfVisitor = String(req.headers['cf-visitor'] || '').toLowerCase();
    if (cfVisitor.includes('"https"')) return true;
    const origin = String(req.headers.origin || '').toLowerCase();
    const referer = String(req.headers.referer || '').toLowerCase();
    if (origin.startsWith('https://') || referer.startsWith('https://')) return true;
    const rawHost = getRequestHost(req).toLowerCase().split(':')[0];
    if (rawHost.endsWith('.run.app') || rawHost.endsWith('.aistudio.google.com') || rawHost.endsWith('.e2b.app')) {
        return true;
    }
    return false;
}

export function getCookieOptions(req: Request, httpOnly: boolean, maxAge?: number) {
    const https = isHttpsRequest(req);
    const crossSiteIframe = config.allowIframeEmbed && https;
    return {
        httpOnly,
        sameSite: (crossSiteIframe ? 'none' : 'lax') as 'none' | 'lax',
        secure: https,
        path: '/',
        ...(crossSiteIframe ? ({ partitioned: true } as Record<string, unknown>) : {}),
        ...(maxAge !== undefined ? { maxAge } : {}),
    };
}

/**
 * Expires a cookie in the legacy v3 `Partitioned` jar (and/or unpartitioned jar)
 * so Chrome CHIPS never keeps a dead duplicate session/CSRF cookie shadowing a fresh login.
 */
export function clearCookieJarVariant(res: Response, name: string, httpOnly: boolean, partitioned: boolean, secure: boolean): void {
    const parts = [
        `${name}=`,
        'Path=/',
        'Max-Age=0',
        'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ];
    if (httpOnly) parts.push('HttpOnly');
    if (partitioned) {
        parts.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
        if (secure) parts.push('Secure');
        parts.push('SameSite=Lax');
    }
    res.append('Set-Cookie', parts.join('; '));
}

export function clearAllCookieVariants(req: Request, res: Response, name: string, httpOnly: boolean): void {
    const https = isHttpsRequest(req);
    clearCookieJarVariant(res, name, httpOnly, false, https);
    if (https) {
        clearCookieJarVariant(res, name, httpOnly, true, true);
    }
}

export function ensureCsrfCookie(req: Request, res: Response, forceSet = false): string {
    const allTokens = getAllCookieValues(req, 'XSRF-TOKEN');
    // Prefer the most recent valid token if duplicate cookies exist (e.g. legacy Partitioned v3 + new v4)
    let token = allTokens.length > 0 ? allTokens[allTokens.length - 1] : '';
    const hasDuplicates = allTokens.length > 1;
    if (!token || token.length < 16) {
        token = crypto.randomBytes(24).toString('hex');
        forceSet = true;
    }
    if (forceSet || hasDuplicates) {
        const https = isHttpsRequest(req);
        const crossSiteIframe = config.allowIframeEmbed && https;
        if (https) {
            clearCookieJarVariant(res, 'XSRF-TOKEN', false, !crossSiteIframe, true);
        }
        res.cookie('XSRF-TOKEN', token, getCookieOptions(req, false));
    }
    return token;
}

const ACTIVITY_WRITE_THROTTLE_MS = 30_000;
const lastActivityWriteMap = new Map<string, number>();

function shouldRecordActivityWrite(key: string): boolean {
    const now = Date.now();
    const prev = lastActivityWriteMap.get(key);
    if (prev && now - prev < ACTIVITY_WRITE_THROTTLE_MS) {
        return false;
    }
    if (lastActivityWriteMap.size > 2000) {
        lastActivityWriteMap.clear();
    }
    lastActivityWriteMap.set(key, now);
    return true;
}

export async function attachSessionUser(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        // 1. Check Bearer API Key first (Client ptlc_ or Application ptla_)
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ')) {
            const rawToken = authHeader.slice(7).trim();
            const isClient = rawToken.startsWith('ptlc_');
            const isApp = rawToken.startsWith('ptla_');
            if (isClient || isApp) {
                const body = rawToken.slice(5);
                const identifier = body.slice(0, 16);
                const secret = body.slice(16);
                if (identifier && secret) {
                    const keyRow = await db.queryOne<any>('SELECT * FROM api_keys WHERE identifier = ?', [identifier]);
                    const expectedType = isApp ? 2 : 1;
                    const rowType = Number(keyRow?.key_type || 1);
                    if (
                        keyRow &&
                        rowType === expectedType &&
                        safeEqual(String(keyRow.token || ''), sha256Hex(secret))
                    ) {
                        const notExpired = !keyRow.expires_at || new Date(keyRow.expires_at) > new Date();
                        const ipAllowed = ipMatchesAllowedList(getClientIp(req), keyRow.allowed_ips);
                        if (notExpired && ipAllowed) {
                            const user = await db.queryOne<AuthUser>('SELECT * FROM users WHERE id = ?', [keyRow.user_id]);
                            if (user && (user.root_admin || !user.account_status || user.account_status === 'approved')) {
                                req.user = user;
                                req.apiKeyId = keyRow.id;
                                req.apiKeyType = rowType;
                                if (shouldRecordActivityWrite(`key:${keyRow.id}`)) {
                                    await db.execute('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [
                                        keyRow.id,
                                    ]);
                                }
                                next();
                                return;
                            }
                        }
                    }
                }
            }
        }

        // 2. Check ALL session cookie values (handles legacy v3 Partitioned + v4 unpartitioned duplicates in Chrome CHIPS!)
        const sids = getAllCookieValues(req, config.sessionCookieName);
        if (sids.length > 0) {
            // Check newest/last cookie first, then fall back to earlier ones
            for (const sid of [...sids].reverse()) {
                const session = await db.queryOne<{ id: string; user_id: number; expires_at: string | Date }>(
                    'SELECT id, user_id, expires_at FROM sessions WHERE id = ?',
                    [sid]
                );
                if (session && parseSqlTimestampMs(session.expires_at) > Date.now()) {
                    const user = await db.queryOne<AuthUser>('SELECT * FROM users WHERE id = ?', [session.user_id]);
                    if (user && (user.root_admin || !user.account_status || user.account_status === 'approved')) {
                        req.user = user;
                        req.sessionId = sid;
                        // Self-heal duplicate legacy Partitioned cookies automatically on first hit
                        if (sids.length > 1 && isHttpsRequest(req)) {
                            const crossSiteIframe = config.allowIframeEmbed;
                            clearCookieJarVariant(res, config.sessionCookieName, true, !crossSiteIframe, true);
                        }
                        if (shouldRecordActivityWrite(`sess:${sid}`)) {
                            await db.execute('UPDATE sessions SET last_activity = ? WHERE id = ?', [
                                Math.floor(Date.now() / 1000),
                                sid,
                            ]);
                        }
                        break;
                    }
                }
            }
        }
    } catch {
        // Ignore auth lookup errors and proceed unauthenticated
    }
    next();
}

export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
    const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
    if (safeMethods.includes(req.method)) {
        next();
        return;
    }
    // Bearer API tokens are exempt from cookie CSRF checks
    if (req.apiKeyId) {
        next();
        return;
    }
    // Signed daemon upload endpoints and remote astro-node heartbeats use dedicated token auth
    if (req.path.startsWith('/api/daemon/') || req.path.startsWith('/api/node-agent/')) {
        next();
        return;
    }

    const cookieTokens = getAllCookieValues(req, 'XSRF-TOKEN');
    const headerToken =
        (req.headers['x-xsrf-token'] as string) ||
        (req.headers['x-csrf-token'] as string) ||
        (req.body?._token as string);

    if (cookieTokens.length === 0 || !headerToken) {
        const msg = cookieTokens.length === 0
            ? 'Session/CSRF cookie was not sent by your browser. Reload the page or open the app URL in a new tab if cookies are blocked in the iframe.'
            : 'CSRF token mismatch. Please refresh the page and try again.';
        res.status(419).json(formatApiError(419, 'TokenMismatchException', msg));
        return;
    }

    try {
        const decoded = decodeURIComponent(headerToken);
        const matched = cookieTokens.some((ct) => safeEqual(ct, decoded));
        if (!matched) {
            res.status(419).json(formatApiError(419, 'TokenMismatchException', 'CSRF token mismatch.'));
            return;
        }
    } catch {
        res.status(419).json(formatApiError(419, 'TokenMismatchException', 'CSRF token mismatch.'));
        return;
    }

    next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
        if (req.originalUrl.startsWith('/api/') || req.xhr || req.headers.accept?.includes('application/json')) {
            res.status(401).json(formatApiError(401, 'AuthenticationException', 'Unauthenticated.'));
        } else {
            res.redirect('/auth/login');
        }
        return;
    }
    next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
        if (req.originalUrl.startsWith('/api/')) {
            res.status(401).json(formatApiError(401, 'AuthenticationException', 'Unauthenticated.'));
        } else {
            res.redirect('/auth/login');
        }
        return;
    }
    if (!req.user.root_admin) {
        if (req.originalUrl.startsWith('/api/')) {
            res.status(403).json(formatApiError(403, 'AccessDeniedHttpException', 'Administrator access required.'));
        } else {
            res.status(403).send('Forbidden: Administrator privileges required.');
        }
        return;
    }
    // Block Client API keys (ptlc_) from calling Admin/Application API routes
    if (req.apiKeyId && req.apiKeyType !== 2) {
        res.status(403).json(
            formatApiError(403, 'AccessDeniedHttpException', 'An Application API key (ptla_) or admin session is required.')
        );
        return;
    }
    next();
}

export function isSuperAdminUser(user?: AuthUser | null): boolean {
    if (!user) return false;
    return Number(user.super_admin || 0) === 1;
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
    requireAdmin(req, res, () => {
        if (!isSuperAdminUser(req.user)) {
            if (req.originalUrl.startsWith('/api/')) {
                res.status(403).json(
                    formatApiError(403, 'SuperAdminRequiredException', 'Only the Protected Super Admin can perform this action.')
                );
            } else {
                res.status(403).send('Forbidden: Super Admin privileges required.');
            }
            return;
        }
        next();
    });
}

export function requireServerAccess(requiredPermission?: string) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.user) {
            res.status(401).json(formatApiError(401, 'AuthenticationException', 'Unauthenticated.'));
            return;
        }

        const param = req.params.server;
        const server = await db.queryOne<any>(
            `SELECT s.*,
                    COALESCE(n.name, 'Local Node') AS node_name,
                    COALESCE(n.fqdn, '127.0.0.1') AS node_fqdn,
                    COALESCE(n.daemonSFTP, 2022) AS daemonSFTP,
                    COALESCE(n.maintenance_mode, 0) AS maintenance_mode,
                    e.features AS egg_features,
                    COALESCE(e.software_type, 'paper') AS software_type,
                    e.docker_images
             FROM servers s
             LEFT JOIN nodes n ON n.id = s.node_id
             LEFT JOIN eggs e ON e.id = s.egg_id
             WHERE s.uuid = ? OR s.uuidShort = ?`,
            [param, param]
        );

        if (!server) {
            res.status(404).json(formatApiError(404, 'NotFoundHttpException', 'Server could not be found.'));
            return;
        }

        const perms = await getUserServerPermissions(req.user, server);
        if (!perms || !hasPermission(perms, requiredPermission)) {
            res.status(403).json(
                formatApiError(403, 'AccessDeniedHttpException', 'You do not have permission to access this resource.')
            );
            return;
        }

        req.server = server;
        req.serverPermissions = perms;
        next();
    };
}
