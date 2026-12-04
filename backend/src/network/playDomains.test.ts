import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildDomainDnsInstructions,
    computeServerCustomDomainTarget,
    generateVerifyToken,
    isValidIpv4,
    normalizeTargetHost,
} from './playDomains';

test('generateVerifyToken emits unique astro-verify=<24-hex> tokens', () => {
    const a = generateVerifyToken();
    const b = generateVerifyToken();
    assert.match(a, /^astro-verify=[a-f0-9]{24}$/);
    assert.match(b, /^astro-verify=[a-f0-9]{24}$/);
    assert.notEqual(a, b);
});

test('isValidIpv4 and normalizeTargetHost handle IPv4, hostnames, and URLs', () => {
    assert.equal(isValidIpv4('203.0.113.10'), true);
    assert.equal(isValidIpv4('999.0.0.1'), false);
    assert.equal(isValidIpv4('play.pinehut.dpdns.org'), false);
    assert.equal(normalizeTargetHost('https://Relay.SkyHost.gg:25565/'), 'relay.skyhost.gg');
    assert.equal(normalizeTargetHost('203.0.113.55'), '203.0.113.55');
});

test('buildDomainDnsInstructions selects A for IPv4 target and CNAME for hostname target with TXT verification', () => {
    const ipRecs = buildDomainDnsInstructions('skyhost.gg', '203.0.113.55', 'astro-verify=deadbeef');
    assert.equal(ipRecs.length, 3);
    assert.equal(ipRecs.find((r) => r.purpose === 'verify')?.type, 'TXT');
    assert.equal(ipRecs.find((r) => r.purpose === 'verify')?.name, '_astro-verify');
    assert.equal(ipRecs.find((r) => r.purpose === 'verify')?.value, 'astro-verify=deadbeef');
    assert.equal(ipRecs.find((r) => r.purpose === 'wildcard')?.type, 'A');
    assert.equal(ipRecs.find((r) => r.purpose === 'wildcard')?.value, '203.0.113.55');

    const hostRecs = buildDomainDnsInstructions('skyhost.gg', 'edge.playit.gg', 'astro-verify=cafebabe');
    assert.equal(hostRecs.find((r) => r.purpose === 'wildcard')?.type, 'CNAME');
    assert.equal(hostRecs.find((r) => r.purpose === 'wildcard')?.value, 'edge.playit.gg');
});

test('computeServerCustomDomainTarget derives active subdomain FQDN and falls back to raw target host', () => {
    assert.equal(computeServerCustomDomainTarget('hellsmp', 'skyhost.gg', '203.0.113.55'), 'hellsmp.skyhost.gg');
    assert.equal(computeServerCustomDomainTarget(null, 'skyhost.gg', '203.0.113.55'), '203.0.113.55');
    assert.equal(computeServerCustomDomainTarget('hellsmp', '', '203.0.113.55'), '203.0.113.55');
});
