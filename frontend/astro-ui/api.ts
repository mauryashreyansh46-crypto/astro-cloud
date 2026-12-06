function getCookie(name: string): string {
    const parts = document.cookie ? document.cookie.split(';') : [];
    const prefix = `${name}=`;
    let found = '';
    for (const part of parts) {
        const t = part.trim();
        if (t.startsWith(prefix)) {
            const raw = t.slice(prefix.length);
            try {
                found = decodeURIComponent(raw);
            } catch {
                found = raw;
            }
        }
    }
    return found;
}

export class ApiError extends Error {
    status: number;
    code?: string;
    data?: any;
    constructor(message: string, status: number, code?: string, data?: any) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.data = data;
    }
}

async function ensureCsrfCookie(force = false): Promise<string> {
    if (force || !getCookie('XSRF-TOKEN')) {
        await fetch('/sanctum/csrf-cookie', { credentials: 'same-origin' }).catch(() => {});
    }
    return getCookie('XSRF-TOKEN');
}

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 530]);
const RETRYABLE_POST_PATHS = new Set(['/auth/login', '/auth/login/checkpoint', '/sanctum/csrf-cookie']);

function isQuickTunnelHost(): boolean {
    try {
        return typeof window !== 'undefined' && /\.trycloudflare\.com$/i.test(window.location.hostname || '');
    } catch {
        return false;
    }
}

function formatGatewayError(status: number): string | null {
    if (status === 530) {
        if (isQuickTunnelHost()) {
            return (
                'Cloudflare Quick Tunnel disconnected or rotated (Error 1033 / HTTP 530). ' +
                'Open the latest URL from your VPS (cat /root/astro-cloud/storage/.cf-tunnel-quick-url), ' +
                'or switch to a permanent custom domain (bash install.sh -> 5 -> [5]).'
            );
        }
        return (
            'Cloudflare Tunnel offline (Error 1033 / HTTP 530). ' +
            'The tunnel is reconnecting — wait 10 seconds and try again, or check "pm2 status" on your VPS.'
        );
    }
    if (status === 502 || status === 504) {
        return `Panel server is restarting or temporarily unreachable (HTTP ${status}). Wait a few seconds and try again.`;
    }
    if (status === 503) {
        return 'Panel service is temporarily unavailable (HTTP 503). Please retry in a few seconds.';
    }
    if (status >= 520 && status <= 526) {
        return `Cloudflare edge could not reach the panel origin (HTTP ${status}). Wait a few seconds and retry.`;
    }
    return null;
}

function sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function canAutoRetry(method: string, url: string): boolean {
    if (method === 'GET' || method === 'HEAD') return true;
    const cleanPath = url.split('?')[0];
    return method === 'POST' && RETRYABLE_POST_PATHS.has(cleanPath);
}

export async function apiRequest<T = any>(
    url: string,
    options: RequestInit = {},
    _retriedCsrf = false,
    _gatewayAttempt = 0
): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');

    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (method !== 'GET' && method !== 'HEAD') {
        const csrf = await ensureCsrfCookie(false);
        if (csrf) headers.set('X-XSRF-TOKEN', csrf);
        if (options.body && typeof options.body === 'string' && !headers.has('Content-Type') && !isFormData) {
            headers.set('Content-Type', 'application/json');
        }
    }

    let res: Response;
    try {
        res = await fetch(url, {
            ...options,
            credentials: 'same-origin',
            headers,
        });
    } catch {
        if (_gatewayAttempt < 2 && canAutoRetry(method, url)) {
            await sleepMs(_gatewayAttempt === 0 ? 1200 : 2500);
            return apiRequest<T>(url, options, _retriedCsrf, _gatewayAttempt + 1);
        }
        throw new ApiError(
            isQuickTunnelHost()
                ? 'Cannot reach panel (Quick Tunnel or DNS offline). Check your latest URL on VPS or refresh with 1.1.1.1 DNS.'
                : 'Cannot reach panel server (network or tunnel offline). Wait a few seconds and try again.',
            0,
            'NetworkError'
        );
    }

    // Automatically retry transient Cloudflare/origin reconnect blips (502/503/504/52x/530)
    // Skip retry loop on permanent 530 for dead Quick Tunnel after 1 quick check so UX stays snappy
    const maxGatewayRetries = res.status === 530 && isQuickTunnelHost() ? 1 : 2;
    if (TRANSIENT_GATEWAY_STATUSES.has(res.status) && _gatewayAttempt < maxGatewayRetries && canAutoRetry(method, url)) {
        await sleepMs(_gatewayAttempt === 0 ? 1200 : 2500);
        return apiRequest<T>(url, options, _retriedCsrf, _gatewayAttempt + 1);
    }

    // Transparently refresh stale CSRF token once on HTTP 419
    if (res.status === 419 && !_retriedCsrf && method !== 'GET' && method !== 'HEAD') {
        await ensureCsrfCookie(true);
        return apiRequest<T>(url, options, true, _gatewayAttempt);
    }

    if (res.status === 401 && !url.startsWith('/auth/')) {
        window.dispatchEvent(new CustomEvent('astro:auth-expired', { detail: { url } }));
    }

    if (res.status === 204) {
        return undefined as T;
    }

    const ct = res.headers.get('content-type') || '';
    const payload = ct.includes('application/json') ? await res.json().catch(() => null) : await res.text();

    if (!res.ok) {
        const gatewayMsg = formatGatewayError(res.status);
        const rawText = typeof payload === 'string' ? payload.trim() : '';
        const looksLikeHtml =
            ct.includes('text/html') || /^<!doctype\s+html/i.test(rawText) || /^<html[\s>]/i.test(rawText);
        const errDetail =
            (typeof payload === 'object' && payload?.errors?.[0]?.detail) ||
            (typeof payload === 'object' && payload?.error) ||
            (typeof payload === 'object' && payload?.message) ||
            gatewayMsg ||
            (!looksLikeHtml && rawText ? rawText.slice(0, 220) : null) ||
            `Request failed (HTTP ${res.status})`;
        const errCode =
            (typeof payload === 'object' && payload?.errors?.[0]?.code) ||
            (res.status === 530 ? 'CloudflareTunnelOffline' : undefined);
        throw new ApiError(errDetail, res.status, errCode, payload);
    }

    return payload as T;
}

export async function copyToClipboard(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // fallback below
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
    } catch {
        return false;
    }
}
