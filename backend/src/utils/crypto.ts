import crypto from 'node:crypto';
import { config } from '../config/index';

const ENC_PREFIX = 'enc:v1:';

function deriveKey(): Buffer {
    return crypto.createHash('sha256').update(config.appKey || config.jwtSecret).digest();
}

/**
 * Encrypts a sensitive secret using AES-256-GCM.
 * Returns empty string/null as-is; avoids double-encrypting values already prefixed with `enc:v1:`.
 */
export function encryptSecret(plain: string): string {
    if (!plain) return plain;
    if (plain.startsWith(ENC_PREFIX)) return plain;
    const key = deriveKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Decrypts a secret produced by `encryptSecret`.
 * Backward-compatible: if the stored value is legacy plaintext (no `enc:v1:` prefix), returns it unchanged.
 */
export function decryptSecret(stored: string | null | undefined): string {
    if (!stored) return '';
    if (!stored.startsWith(ENC_PREFIX)) return stored;
    try {
        const rest = stored.slice(ENC_PREFIX.length);
        const parts = rest.split('.');
        if (parts.length !== 3) return '';
        const [ivB64, tagB64, dataB64] = parts;
        const key = deriveKey();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(dataB64, 'base64url')),
            decipher.final(),
        ]);
        return decrypted.toString('utf8');
    } catch {
        return '';
    }
}

/**
 * Constant-time string comparison safe for differing byte lengths.
 */
export function safeEqual(a: string, b: string): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        // Perform dummy comparison to reduce length-timing leakage
        const dummy = Buffer.alloc(bufA.length);
        crypto.timingSafeEqual(bufA, dummy);
        return false;
    }
    if (bufA.length === 0) return true;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Masks a token for safe display in API lists (shows first 4 and last 4 characters).
 */
export function maskToken(token: string | null | undefined): string {
    if (!token) return '';
    if (token.length <= 10) return '••••••••';
    return `${token.slice(0, 4)}••••••••••••${token.slice(-4)}`;
}

/**
 * Escapes JSON safely for embedding inside HTML <script> tags (prevents </script> and XSS breakout).
 */
export function safeJsonForHtml(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}
