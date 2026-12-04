import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeSubuserPermissions } from '../auth/permissions';
import { decryptSecret, encryptSecret, maskToken, safeEqual, safeJsonForHtml } from './crypto';
import { assertPublicHttpUrl, isPrivateOrReservedIp, isValidServerPort, sanitizeJarFilename } from './networkSafety';

test('encryptSecret / decryptSecret roundtrip and legacy plaintext compatibility', () => {
    const secret = 'MTIzNDU2Nzg5.FAKE_DISCORD_TOKEN.abcdef123456';
    const enc = encryptSecret(secret);
    assert.ok(enc.startsWith('enc:v1:'));
    assert.notEqual(enc, secret);
    assert.equal(decryptSecret(enc), secret);
    // Double encrypt is idempotent
    assert.equal(encryptSecret(enc), enc);
    // Legacy plaintext rows remain readable
    assert.equal(decryptSecret('legacy-plain-token'), 'legacy-plain-token');
});

test('safeEqual handles matching, non-matching, and different-length strings', () => {
    assert.equal(safeEqual('abcdef', 'abcdef'), true);
    assert.equal(safeEqual('abcdef', 'abcdeg'), false);
    assert.equal(safeEqual('short', 'much-longer-secret'), false);
    assert.equal(safeEqual('', ''), true);
});

test('maskToken redacts middle characters of sensitive node tokens', () => {
    const masked = maskToken('abcdef1234567890wxyz');
    assert.ok(masked.startsWith('abcd'));
    assert.ok(masked.endsWith('wxyz'));
    assert.ok(!masked.includes('1234567890'));
});

test('safeJsonForHtml escapes script breakout sequences', () => {
    const payload = { username: '</script><img src=x onerror=alert(1)>', bio: 'a & b' };
    const out = safeJsonForHtml(payload);
    assert.ok(!out.includes('</script>'));
    assert.ok(!out.includes('<img'));
    assert.ok(out.includes('\\u003c/script\\u003e'));
});

test('isPrivateOrReservedIp blocks loopback, RFC1918, metadata, CGNAT, and mapped IPv6', () => {
    for (const ip of [
        '127.0.0.1',
        '10.0.0.5',
        '172.16.0.1',
        '172.31.255.254',
        '192.168.1.10',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '::1',
        'fc00::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '::ffff:169.254.169.254',
    ]) {
        assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
    }
    assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
    assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
});

test('assertPublicHttpUrl rejects SSRF URLs and non-HTTP schemes', async () => {
    await assert.rejects(() => assertPublicHttpUrl('http://127.0.0.1:3000/healthz'));
    await assert.rejects(() => assertPublicHttpUrl('http://169.254.169.254/latest/meta-data/'));
    await assert.rejects(() => assertPublicHttpUrl('http://localhost:8080/health'));
    await assert.rejects(() => assertPublicHttpUrl('file:///etc/passwd'));
    await assert.rejects(() => assertPublicHttpUrl('http://user:pass@1.1.1.1/'));
});

test('sanitizeJarFilename blocks path traversal and accepts valid JAR names', () => {
    assert.equal(sanitizeJarFilename('server.jar'), 'server.jar');
    assert.equal(sanitizeJarFilename('paper-1.21.4-222.jar'), 'paper-1.21.4-222.jar');
    assert.throws(() => sanitizeJarFilename('../../server.ts'));
    assert.throws(() => sanitizeJarFilename('../evil.jar'));
    assert.throws(() => sanitizeJarFilename('sub/server.jar'));
    assert.throws(() => sanitizeJarFilename('script.sh'));
});

test('sanitizeSubuserPermissions strips wildcard * and prevents privilege escalation', () => {
    const ownerGrant = sanitizeSubuserPermissions(['*', 'control.start', 'unknown.perm', 'file.read'], ['*']);
    assert.deepEqual(ownerGrant.sort(), ['control.start', 'file.read']);

    assert.throws(() =>
        sanitizeSubuserPermissions(['control.start', 'file.delete'], ['control.start', 'user.create'])
    );
});

test('isValidServerPort validates unprivileged TCP range', () => {
    assert.equal(isValidServerPort(25565), true);
    assert.equal(isValidServerPort(1024), true);
    assert.equal(isValidServerPort(80), false);
    assert.equal(isValidServerPort(70000), false);
    assert.equal(isValidServerPort('25565; rm -rf /'), false);
});
