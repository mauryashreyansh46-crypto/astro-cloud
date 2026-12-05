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

export async function apiRequest<T = any>(
    url: string,
    options: RequestInit = {},
    _retriedCsrf = false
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

    const res = await fetch(url, {
        ...options,
        credentials: 'same-origin',
        headers,
    });

    // Transparently refresh stale CSRF token once on HTTP 419
    if (res.status === 419 && !_retriedCsrf && method !== 'GET' && method !== 'HEAD') {
        await ensureCsrfCookie(true);
        return apiRequest<T>(url, options, true);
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
        const errDetail =
            (typeof payload === 'object' && payload?.errors?.[0]?.detail) ||
            (typeof payload === 'object' && payload?.error) ||
            (typeof payload === 'object' && payload?.message) ||
            (typeof payload === 'string' && payload.trim().slice(0, 220)) ||
            `Request failed (${res.status})`;
        const errCode = typeof payload === 'object' ? payload?.errors?.[0]?.code : undefined;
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
