import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
    ensureServerDirLinked,
    isValidDiskServerFolderName,
    sanitizeExtraScanRoot,
    scanRootsForDiskServers,
} from './minekub';
import { computeDirectorySizeAsync } from '../processes/ServerProcessManager';

test('sanitizeExtraScanRoot rejects dangerous system directories and relative paths', () => {
    assert.equal(sanitizeExtraScanRoot(''), null);
    assert.equal(sanitizeExtraScanRoot('relative/path'), null);
    assert.equal(sanitizeExtraScanRoot('/'), null);
    assert.equal(sanitizeExtraScanRoot('/etc'), null);
    assert.equal(sanitizeExtraScanRoot('/etc/ssh'), null);
    assert.equal(sanitizeExtraScanRoot('/proc/1'), null);
    assert.equal(sanitizeExtraScanRoot('/sys/class'), null);
    assert.equal(sanitizeExtraScanRoot('/root/bad\0dir'), null);
    assert.equal(sanitizeExtraScanRoot('/var/lib/pterodactyl/volumes'), '/var/lib/pterodactyl/volumes');
    assert.equal(sanitizeExtraScanRoot('/root/my-mc-servers/'), '/root/my-mc-servers');
});

test('isValidDiskServerFolderName allows UUIDs and safe custom names while blocking traversal', () => {
    assert.equal(isValidDiskServerFolderName('82e8e5c5-8a45-4a11-bf4a-8f4ef7db0ded'), true);
    assert.equal(isValidDiskServerFolderName('smp_v2.1'), true);
    assert.equal(isValidDiskServerFolderName('hub'), true);
    assert.equal(isValidDiskServerFolderName('.hidden'), false);
    assert.equal(isValidDiskServerFolderName('..'), false);
    assert.equal(isValidDiskServerFolderName('a..b'), false);
    assert.equal(isValidDiskServerFolderName('bad/name'), false);
    assert.equal(isValidDiskServerFolderName('x'), false);
});

test('scanRootsForDiskServers finds custom-named MC folders, ignores empty non-UUID junk, and symlink disk size works safely', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'astro-discover-test-'));
    try {
        const primary = path.join(tmp, 'primary');
        const customRoot = path.join(tmp, 'custom_volumes');
        fs.mkdirSync(primary, { recursive: true });
        fs.mkdirSync(customRoot, { recursive: true });

        // Custom-named populated Minecraft server folder
        const smpDir = path.join(customRoot, 'smp_s2');
        fs.mkdirSync(path.join(smpDir, 'world'), { recursive: true });
        fs.writeFileSync(path.join(smpDir, 'server.properties'), 'server-port=25566\nmotd=Survival S2\n');
        fs.writeFileSync(path.join(smpDir, 'world', 'level.dat'), Buffer.alloc(4096, 1));

        // Empty non-UUID directory should be ignored
        fs.mkdirSync(path.join(customRoot, 'tmp'), { recursive: true });

        // Classic UUID folder
        const uuidDir = path.join(customRoot, '11111111-2222-3333-4444-555555555555');
        fs.mkdirSync(uuidDir, { recursive: true });
        fs.writeFileSync(path.join(uuidDir, 'paper.jar'), Buffer.alloc(2048, 2));

        const found = scanRootsForDiskServers([primary, customRoot]);
        const names = found.map((f) => f.uuid);
        assert.ok(names.includes('smp_s2'), 'should find custom-named MC folder');
        assert.ok(names.includes('11111111-2222-3333-4444-555555555555'), 'should find UUID folder');
        assert.ok(!names.includes('tmp'), 'should ignore empty non-UUID folder');

        // Untrusted root rejected without extraTrustedRoot
        const denied = ensureServerDirLinked(primary, 'smp_s2', customRoot);
        assert.equal(denied.linked, false);
        assert.equal(denied.reason, 'untrusted_root');

        // Explicit admin-validated extraTrustedRoot succeeds with zero-copy symlink
        const ok = ensureServerDirLinked(primary, 'smp_s2', customRoot, customRoot);
        assert.equal(ok.linked, true);
        assert.ok(fs.lstatSync(path.join(primary, 'smp_s2')).isSymbolicLink());

        // Create a symlink loop inside smpDir and confirm computeDirectorySizeAsync terminates & measures real bytes!
        fs.symlinkSync(smpDir, path.join(smpDir, 'loop_self'), 'dir');
        const bytes = await computeDirectorySizeAsync(path.join(primary, 'smp_s2'));
        assert.ok(bytes >= 4096, `expected >= 4096 bytes through symlink, got ${bytes}`);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
