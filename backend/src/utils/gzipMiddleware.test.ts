import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import zlib from 'node:zlib';
import express from 'express';
import { createGzipMiddleware } from './gzipMiddleware';

function rawGet(
    port: number,
    path: string,
    headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
}

test('createGzipMiddleware preserves text/html on untyped HTML strings and appends Vary', async () => {
    const app = express();
    app.use(createGzipMiddleware(1024));

    const bigHtml = `<!DOCTYPE html><html><body>${'hello astro cloud panel '.repeat(120)}</body></html>`;
    app.get('/server/82e8e5c5', (_req, res) => {
        res.setHeader('Vary', 'Cookie');
        // Untyped string — mimics Express res.render('wrapper', ...)
        res.send(bigHtml);
    });
    app.get('/api/big', (_req, res) => {
        res.json({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, name: `srv-${i}` })) });
    });
    app.get('/api/text', (_req, res) => {
        res.type('text/plain').send('line=value\n'.repeat(200));
    });
    app.get('/api/binary', (_req, res) => {
        res.send(Buffer.alloc(2048, 0xab));
    });
    app.get('/api/attachment', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', 'attachment; filename="log.txt"');
        res.send('x'.repeat(3000));
    });
    app.get('/api/small', (_req, res) => {
        res.send('<p>tiny</p>');
    });
    app.get('/api/empty', (_req, res) => {
        res.status(204).end();
    });

    const server = await new Promise<http.Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address() as { port: number };

    try {
        // 1. Gzipped untyped HTML must ALWAYS be text/html (NEVER application/octet-stream!)
        const htmlRes = await rawGet(port, '/server/82e8e5c5', { 'Accept-Encoding': 'gzip' });
        assert.equal(htmlRes.status, 200);
        assert.match(String(htmlRes.headers['content-type']), /^text\/html;\s*charset=utf-8$/i);
        assert.equal(htmlRes.headers['content-encoding'], 'gzip');
        const vary = String(htmlRes.headers['vary'] || '');
        assert.match(vary, /Cookie/i);
        assert.match(vary, /Accept-Encoding/i);
        assert.equal(zlib.gunzipSync(htmlRes.body).toString('utf8'), bigHtml);

        // 2. Uncompressed HTML still returns plain text/html
        const rawHtml = await rawGet(port, '/server/82e8e5c5');
        assert.equal(rawHtml.headers['content-encoding'], undefined);
        assert.match(String(rawHtml.headers['content-type']), /^text\/html/i);
        assert.equal(rawHtml.body.toString('utf8'), bigHtml);

        // 3. Large JSON is gzipped with application/json Content-Type
        const jsonRes = await rawGet(port, '/api/big', { 'Accept-Encoding': 'gzip' });
        assert.equal(jsonRes.headers['content-encoding'], 'gzip');
        assert.match(String(jsonRes.headers['content-type']), /^application\/json/i);
        const parsed = JSON.parse(zlib.gunzipSync(jsonRes.body).toString('utf8'));
        assert.equal(parsed.items.length, 80);

        // 4. Typed text/plain preserves text/plain and adds charset=utf-8
        const txtRes = await rawGet(port, '/api/text', { 'Accept-Encoding': 'gzip' });
        assert.equal(txtRes.headers['content-encoding'], 'gzip');
        assert.match(String(txtRes.headers['content-type']), /^text\/plain;\s*charset=utf-8$/i);

        // 5. Untyped binary Buffers are NOT gzipped
        const binRes = await rawGet(port, '/api/binary', { 'Accept-Encoding': 'gzip' });
        assert.equal(binRes.headers['content-encoding'], undefined);
        assert.equal(binRes.body.length, 2048);

        // 6. Content-Disposition: attachment is NOT gzipped
        const attRes = await rawGet(port, '/api/attachment', { 'Accept-Encoding': 'gzip' });
        assert.equal(attRes.headers['content-encoding'], undefined);
        assert.equal(attRes.body.length, 3000);

        // 7. Small payloads (< 1024 B) stay uncompressed with text/html
        const smallRes = await rawGet(port, '/api/small', { 'Accept-Encoding': 'gzip' });
        assert.equal(smallRes.headers['content-encoding'], undefined);
        assert.match(String(smallRes.headers['content-type']), /^text\/html/i);

        // 8. 204 responses stay untouched
        const emptyRes = await rawGet(port, '/api/empty', { 'Accept-Encoding': 'gzip' });
        assert.equal(emptyRes.status, 204);
        assert.equal(emptyRes.headers['content-encoding'], undefined);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});
