import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHexColor, slugifyBrand } from './branding';

test('slugifyBrand normalizes hosting brand names for console prompts', () => {
    assert.equal(slugifyBrand('TradeHost MC'), 'tradehost-mc');
    assert.equal(slugifyBrand('  PineHut   Cloud!! 24/7 '), 'pinehut-cloud-24-7');
    assert.equal(slugifyBrand(''), 'panel');
    assert.equal(slugifyBrand('###'), 'panel');
    assert.ok(slugifyBrand('A'.repeat(100)).length <= 32);
});

test('parseHexColor parses 6-digit hex colors with fallback', () => {
    assert.equal(parseHexColor('#10b981'), 0x10b981);
    assert.equal(parseHexColor('FF5500'), 0xff5500);
    assert.equal(parseHexColor(' #06B6D4 '), 0x06b6d4);
    assert.equal(parseHexColor('invalid', 0x3b82f6), 0x3b82f6);
    assert.equal(parseHexColor('', 0x10b981), 0x10b981);
    assert.equal(parseHexColor('#fff', 0x10b981), 0x10b981);
    assert.equal(parseHexColor(null, 0xabcdef), 0xabcdef);
});
