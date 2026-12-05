import zlib from 'node:zlib';
import { NextFunction, Request, RequestHandler, Response } from 'express';

const COMPRESSIBLE_CT_RE = /^(text\/|application\/(json|javascript|xml|xhtml\+xml)|image\/svg\+xml)/i;
const SKIP_PATH_RE = /\/(download|backups\/[^/]+\/download|upload)/;

/**
 * Lightweight zero-dependency gzip compression middleware for HTML/JS/CSS/JSON/text (> 1 KB).
 *
 * Critically, preserves Express's default `Content-Type: text/html; charset=utf-8` for untyped
 * string bodies (such as `res.render(...)` HTML) BEFORE handing a gzipped Buffer to `origSend`,
 * preventing Express from defaulting to `application/octet-stream` (which causes browsers to
 * download pages under Helmet `X-Content-Type-Options: nosniff`).
 */
export function createGzipMiddleware(minBytes = 1024): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
        const ae = String(req.headers['accept-encoding'] || '');
        if (!/\bgzip\b/i.test(ae) || req.method === 'HEAD') {
            next();
            return;
        }
        if (SKIP_PATH_RE.test(req.path)) {
            next();
            return;
        }

        const origSend = res.send.bind(res);
        res.send = ((body?: any) => {
            if (res.headersSent || res.getHeader('Content-Encoding')) {
                return origSend(body);
            }
            const status = res.statusCode || 200;
            if (status < 200 || status === 204 || status === 304) {
                return origSend(body);
            }
            const cd = String(res.getHeader('Content-Disposition') || '');
            if (/^\s*attachment\b/i.test(cd)) {
                return origSend(body);
            }
            if (body === undefined || body === null) {
                return origSend(body);
            }

            const existingCt = String(res.getHeader('Content-Type') || '');
            const isCompressibleCt = COMPRESSIBLE_CT_RE.test(existingCt);

            let buf: Buffer | null = null;
            if (typeof body === 'string') {
                if (!existingCt) {
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                } else if (!isCompressibleCt) {
                    return origSend(body);
                } else if (!/charset=/i.test(existingCt)) {
                    res.setHeader('Content-Type', `${existingCt}; charset=utf-8`);
                }
                buf = Buffer.from(body, 'utf8');
            } else if (Buffer.isBuffer(body)) {
                // Never compress untyped or binary Buffers (images, JARs, archives, downloads)
                if (!existingCt || !isCompressibleCt) {
                    return origSend(body);
                }
                buf = body;
            } else {
                // Objects/numbers/booleans: let Express serialize via res.json() first, which re-enters res.send(string)
                return origSend(body);
            }

            if (buf.length < minBytes) {
                return origSend(body);
            }

            try {
                const gz = zlib.gzipSync(buf, { level: 6 });
                res.setHeader('Content-Encoding', 'gzip');
                // Append Accept-Encoding without clobbering existing Vary headers (e.g. Vary: Cookie)
                res.vary('Accept-Encoding');
                res.removeHeader('ETag');
                res.setHeader('Content-Length', String(gz.length));
                return origSend(gz);
            } catch {
                return origSend(body);
            }
        }) as Response['send'];

        next();
    };
}
