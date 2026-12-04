import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

const MAX_REDIRECTS = 5;

function ipv4ToInt(ip: string): number {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return -1;
    return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
    let ip = rawIp.trim().toLowerCase();
    // Handle IPv6 zone index (fe80::1%eth0)
    const pct = ip.indexOf('%');
    if (pct !== -1) ip = ip.slice(0, pct);

    // Unwrap IPv4-mapped IPv6 addresses (::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
        const mapped = ip.slice(7);
        if (net.isIPv4(mapped)) {
            ip = mapped;
        } else if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped)) {
            const [hi, lo] = mapped.split(':').map((h) => parseInt(h, 16));
            ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        }
    }

    if (net.isIPv4(ip)) {
        const n = ipv4ToInt(ip);
        if (n < 0) return true;
        const first = (n >>> 24) & 255;
        const second = (n >>> 16) & 255;
        if (first === 0) return true;                                  // 0.0.0.0/8 (unspecified)
        if (first === 10) return true;                                 // 10.0.0.0/8 (RFC1918)
        if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
        if (first === 127) return true;                                // 127.0.0.0/8 (loopback)
        if (first === 169 && second === 254) return true;              // 169.254.0.0/16 (link-local / cloud metadata)
        if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 (RFC1918)
        if (first === 192 && second === 0 && ((n >>> 8) & 255) === 0) return true; // 192.0.0.0/24
        if (first === 192 && second === 168) return true;              // 192.168.0.0/16 (RFC1918)
        if (first === 198 && (second === 18 || second === 19)) return true; // benchmark
        if (first >= 224) return true;                                 // multicast + reserved + broadcast
        return false;
    }

    if (net.isIPv6(ip)) {
        if (ip === '::' || ip === '::1') return true;
        // Unique local (fc00::/7)
        if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
        // Link-local (fe80::/10)
        if (/^fe[89ab]/.test(ip)) return true;
        // Multicast (ff00::/8)
        if (ip.startsWith('ff')) return true;
        // Documentation / discard / 6to4 private
        if (ip.startsWith('2001:db8:') || ip.startsWith('100::')) return true;
        return false;
    }

    return true;
}

/**
 * Validates that a URL is public HTTP/HTTPS and does not resolve to any private,
 * loopback, link-local, or cloud metadata IP address.
 */
export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Invalid URL format.');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http:// and https:// URLs are allowed.');
    }
    if (parsed.username || parsed.password) {
        throw new Error('URLs with embedded credentials are not allowed.');
    }

    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
        throw new Error('Access to local or internal hostnames is blocked.');
    }

    if (net.isIP(hostname)) {
        if (isPrivateOrReservedIp(hostname)) {
            throw new Error('Access to private or reserved IP addresses is blocked.');
        }
        return parsed;
    }

    let records: Array<{ address: string; family: number }>;
    try {
        records = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
        throw new Error(`Could not resolve hostname: ${hostname}`);
    }

    if (!records || records.length === 0) {
        throw new Error(`No DNS records found for hostname: ${hostname}`);
    }

    for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
            throw new Error('URL resolves to a private, loopback, or reserved IP address and was blocked.');
        }
    }

    return parsed;
}

export interface SafeFetchOptions {
    maxBytes: number;
    timeoutMs?: number;
    headers?: Record<string, string>;
    allowedContentTypes?: string[];
}

/**
 * SSRF-safe fetch with manual redirect verification, abort timeout, and strict streaming byte cap.
 */
export async function safeFetchBuffer(rawUrl: string, opts: SafeFetchOptions): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
    const timeoutMs = opts.timeoutMs ?? 60_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        let currentUrl = rawUrl;
        let res: Response | null = null;

        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const validated = await assertPublicHttpUrl(currentUrl);
            res = await fetch(validated.toString(), {
                method: 'GET',
                redirect: 'manual',
                signal: controller.signal,
                headers: {
                    'User-Agent': 'AstroCloud/4.0 (+https://github.com/mauryashreyansh46-crypto/astro-cloud)',
                    ...(opts.headers || {}),
                },
            });

            if (res.status >= 300 && res.status < 400) {
                const location = res.headers.get('location');
                if (!location) throw new Error(`Redirect (${res.status}) missing Location header.`);
                if (hop === MAX_REDIRECTS) throw new Error('Too many redirects.');
                currentUrl = new URL(location, validated).toString();
                // Cancel body stream of redirect response
                await res.body?.cancel().catch(() => {});
                continue;
            }
            break;
        }

        if (!res || !res.ok) {
            throw new Error(`Remote download failed with HTTP ${res?.status ?? 'error'}.`);
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (opts.allowedContentTypes && opts.allowedContentTypes.length > 0) {
            const okType = opts.allowedContentTypes.some((prefix) => contentType.startsWith(prefix));
            if (!okType && contentType !== 'application/octet-stream') {
                throw new Error(`Unsupported content type: ${contentType || 'unknown'}`);
            }
        }

        const contentLength = Number(res.headers.get('content-length') || 0);
        if (contentLength > opts.maxBytes) {
            throw new Error(`Remote file exceeds maximum allowed size of ${Math.round(opts.maxBytes / (1024 * 1024))} MB.`);
        }

        if (!res.body) {
            return { buffer: Buffer.alloc(0), contentType, finalUrl: currentUrl };
        }

        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                total += value.byteLength;
                if (total > opts.maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new Error(`Remote file exceeded maximum allowed size of ${Math.round(opts.maxBytes / (1024 * 1024))} MB.`);
                }
                chunks.push(value);
            }
        }

        return {
            buffer: Buffer.concat(chunks, total),
            contentType,
            finalUrl: currentUrl,
        };
    } catch (err) {
        if ((err as Error).name === 'AbortError') {
            throw new Error(`Remote download timed out after ${Math.round(timeoutMs / 1000)}s.`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Sanitizes a Minecraft server JAR filename so it cannot contain path traversal segments or slashes.
 */
export function sanitizeJarFilename(raw: string | null | undefined, fallback = 'server.jar'): string {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return fallback;
    if (cleaned.includes('/') || cleaned.includes('\\') || cleaned.includes('..') || cleaned.includes('\0')) {
        throw new Error('Invalid JAR filename: path separators and traversal sequences are not allowed.');
    }
    const base = path.basename(cleaned);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.jar$/i.test(base)) {
        throw new Error('Invalid JAR filename: must match [a-zA-Z0-9._-]+.jar.');
    }
    return base;
}

/**
 * Validates that a network port number is within the safe unprivileged TCP/UDP range.
 */
export function isValidServerPort(port: unknown): boolean {
    const n = Number(port);
    return Number.isInteger(n) && n >= 1024 && n <= 65535;
}
