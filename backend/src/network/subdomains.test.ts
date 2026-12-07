import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeHandshakeHost, parseMinecraftHandshake } from './mcSubdomainRouter';
import {
    deriveBaseDomainFromHost,
    formatSubdomainFqdn,
    parseHostAndPort,
    slugifySubdomain,
    validateCustomDomain,
    validateSubdomainLabel,
} from './subdomains';

function encodeVarInt(v: number): Buffer {
    const out: number[] = [];
    let n = v >>> 0;
    do {
        let b = n & 0x7f;
        n >>>= 7;
        if (n !== 0) b |= 0x80;
        out.push(b);
    } while (n !== 0);
    return Buffer.from(out);
}

function buildMcHandshakePacket(host: string, port = 25565, nextState = 2, protocol = 769): Buffer {
    const hostBuf = Buffer.from(host, 'utf8');
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(port, 0);
    const body = Buffer.concat([
        encodeVarInt(0x00),
        encodeVarInt(protocol),
        encodeVarInt(hostBuf.length),
        hostBuf,
        portBuf,
        encodeVarInt(nextState),
    ]);
    return Buffer.concat([encodeVarInt(body.length), body]);
}

test('deriveBaseDomainFromHost strips panel prefix while preserving multi-part suffixes like dpdns.org', () => {
    assert.equal(deriveBaseDomainFromHost('https://panel.pinehut.dpdns.org'), 'pinehut.dpdns.org');
    assert.equal(deriveBaseDomainFromHost('panel.pinehut.dpdns.org:443'), 'pinehut.dpdns.org');
    assert.equal(deriveBaseDomainFromHost('https://dash.myhost.com/servers'), 'myhost.com');
    assert.equal(deriveBaseDomainFromHost('https://pinehut.dpdns.org'), 'pinehut.dpdns.org');
    assert.equal(deriveBaseDomainFromHost('http://localhost:3000'), '');
    assert.equal(deriveBaseDomainFromHost('127.0.0.1:1004'), '');
});

test('slugifySubdomain and validateSubdomainLabel handle names, hyphens, and reserved words', () => {
    assert.equal(slugifySubdomain('Hell SMP'), 'hellsmp');
    assert.equal(slugifySubdomain('Survival-SMP 2!'), 'survival-smp2');
    assert.equal(slugifySubdomain('  --My_Craft--  '), 'my-craft');

    assert.equal(validateSubdomainLabel('hellsmp').valid, true);
    assert.equal(validateSubdomainLabel('hell-smp').valid, true);
    assert.equal(validateSubdomainLabel('ab').valid, false);
    assert.equal(validateSubdomainLabel('panel').valid, false);
    assert.equal(validateSubdomainLabel('www').valid, false);
    assert.equal(validateSubdomainLabel('admin').valid, false);

    assert.equal(formatSubdomainFqdn('hellsmp', 'pinehut.dpdns.org'), 'hellsmp.pinehut.dpdns.org');
});

test('validateCustomDomain accepts valid hostnames and rejects URLs/IPs', () => {
    assert.deepEqual(validateCustomDomain('https://Play.MyServer.com/'), { valid: true, domain: 'play.myserver.com' });
    assert.equal(validateCustomDomain('192.168.1.5').valid, false);
    assert.equal(validateCustomDomain('localhost').valid, false);
    assert.equal(validateCustomDomain('not a domain').valid, false);
    assert.deepEqual(validateCustomDomain(''), { valid: true, domain: '' });
});

test('parseMinecraftHandshake decodes standard, Forge FML, status ping, and incomplete packets', () => {
    const pkt = buildMcHandshakePacket('HellSMP.pinehut.dpdns.org.', 25565, 2, 769);
    const parsed = parseMinecraftHandshake(pkt);
    assert.ok(parsed && parsed !== 'incomplete');
    assert.equal(parsed.serverAddress, 'hellsmp.pinehut.dpdns.org');
    assert.equal(parsed.serverPort, 25565);
    assert.equal(parsed.nextState, 2);
    assert.equal(parsed.protocolVersion, 769);

    // Partial/fragmented TCP frame returns 'incomplete'
    assert.equal(parseMinecraftHandshake(pkt.subarray(0, 5)), 'incomplete');

    // Forge FML3 suffix stripped cleanly
    const forgePkt = buildMcHandshakePacket('modded.pinehut.dpdns.org\0FML3\0', 25565, 1, 767);
    const parsedForge = parseMinecraftHandshake(forgePkt);
    assert.ok(parsedForge && parsedForge !== 'incomplete');
    assert.equal(parsedForge.serverAddress, 'modded.pinehut.dpdns.org');
    assert.equal(parsedForge.nextState, 1);
    assert.equal(normalizeHandshakeHost('smp.example.com///extra.'), 'smp.example.com');
});

test('parseHostAndPort preserves host:port for playit.gg / bore.pub relays and bare IPv4 hosts', () => {
    assert.deepEqual(parseHostAndPort('agent.gl.joinmc.link:31415'), {
        raw: 'agent.gl.joinmc.link:31415',
        host: 'agent.gl.joinmc.link',
        port: 31415,
    });
    assert.deepEqual(parseHostAndPort('https://Bore.Pub:44210/path'), {
        raw: 'bore.pub:44210',
        host: 'bore.pub',
        port: 44210,
    });
    assert.deepEqual(parseHostAndPort('203.0.113.10'), {
        raw: '203.0.113.10',
        host: '203.0.113.10',
        port: null,
    });
    assert.deepEqual(parseHostAndPort('203.0.113.10:25570'), {
        raw: '203.0.113.10:25570',
        host: '203.0.113.10',
        port: 25570,
    });
    assert.deepEqual(parseHostAndPort(''), { raw: '', host: '', port: null });
    assert.deepEqual(parseHostAndPort('bad.host:99999'), { raw: 'bad.host', host: 'bad.host', port: null });
});
