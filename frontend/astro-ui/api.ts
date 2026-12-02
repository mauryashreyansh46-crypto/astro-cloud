function getCookie(name: string): string {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : '';
}

export async function apiRequest<T = any>(url: string, options: RequestInit = {}): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');

    if (method !== 'GET' && method !== 'HEAD') {
        if (!getCookie('XSRF-TOKEN')) {
            await fetch('/sanctum/csrf-cookie', { credentials: 'same-origin' });
        }
        const csrf = getCookie('XSRF-TOKEN');
        if (csrf) headers.set('X-XSRF-TOKEN', csrf);
        if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
            headers.set('Content-Type', 'application/json');
        }
    }

    const res = await fetch(url, {
        ...options,
        credentials: 'same-origin',
        headers,
    });

    if (res.status === 204) {
        return undefined as T;
    }

    const ct = res.headers.get('content-type') || '';
    const payload = ct.includes('application/json') ? await res.json() : await res.text();

    if (!res.ok) {
        const errDetail =
            (typeof payload === 'object' && payload?.errors?.[0]?.detail) ||
            (typeof payload === 'object' && payload?.message) ||
            (typeof payload === 'string' && payload) ||
            `Request failed (${res.status})`;
        const errCode = typeof payload === 'object' ? payload?.errors?.[0]?.code : undefined;
        const err = new Error(errDetail) as Error & { status?: number; code?: string };
        err.status = res.status;
        err.code = errCode;
        throw err;
    }

    return payload as T;
}
