import assert from 'node:assert/strict';
import test from 'node:test';
import { clampDelaySeconds, shouldAutoStartOnBoot } from './bootRecovery';

test('shouldAutoStartOnBoot starts previously running active servers and respects auto_start/suspended flags', () => {
    // Previously running + auto_start enabled -> START
    assert.equal(shouldAutoStartOnBoot({ status: null, auto_start: 1, was_running: 1, restart_policy: 'on-failure' }), true);
    // Explicitly stopped + on-failure -> DO NOT START
    assert.equal(shouldAutoStartOnBoot({ status: null, auto_start: 1, was_running: 0, restart_policy: 'on-failure' }), false);
    // Explicitly stopped + policy=always + auto_start=1 -> START
    assert.equal(shouldAutoStartOnBoot({ status: null, auto_start: 1, was_running: 0, restart_policy: 'always' }), true);
    // auto_start explicitly disabled -> NEVER START even if was_running=1 or policy=always
    assert.equal(shouldAutoStartOnBoot({ status: null, auto_start: 0, was_running: 1, restart_policy: 'always' }), false);
    // Suspended -> NEVER START
    assert.equal(shouldAutoStartOnBoot({ status: 'suspended', auto_start: 1, was_running: 1, restart_policy: 'always' }), false);
    // Installing -> NEVER START
    assert.equal(shouldAutoStartOnBoot({ status: 'installing', auto_start: 1, was_running: 1, restart_policy: 'always' }), false);
});

test('clampDelaySeconds safely bounds stagger delay between 1s and 60s', () => {
    assert.equal(clampDelaySeconds(undefined), 6);
    assert.equal(clampDelaySeconds(0), 6);
    assert.equal(clampDelaySeconds(-5), 6);
    assert.equal(clampDelaySeconds('10'), 10);
    assert.equal(clampDelaySeconds(999), 60);
    assert.equal(clampDelaySeconds(1), 1);
});
