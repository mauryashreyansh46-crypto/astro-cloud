#!/usr/bin/env node
/**
 * Astro Cloud v4.3.8 — Fast Production Server & Remote Node Bundler (~100ms)
 * Compiles server.ts -> backend/bundle/server.mjs and astro-node.ts -> backend/bundle/astro-node.mjs
 * with external node_modules so PM2 runs a SINGLE native Node.js PID with ZERO tsx wrapper
 * and ZERO runtime esbuild daemon (~100-115 MB less RAM per VPS!).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'backend', 'bundle');

function loadEsbuild() {
    const searchPaths = [
        ROOT,
        path.join(ROOT, 'node_modules', 'tsx', 'node_modules'),
        path.join(ROOT, 'node_modules'),
    ];
    for (const base of searchPaths) {
        try {
            const resolved = require.resolve('esbuild', { paths: [base] });
            return require(resolved);
        } catch {
            // try next candidate
        }
    }
    throw new Error('esbuild not found in node_modules or node_modules/tsx/node_modules');
}

const CJS_SHIM =
    'import { createRequire as __astroCreateRequire } from "node:module";' +
    'const require = __astroCreateRequire(import.meta.url);';

async function main() {
    const esbuild = loadEsbuild();
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const targets = [
        { entry: path.join(ROOT, 'server.ts'), out: path.join(OUT_DIR, 'server.mjs'), label: 'server.mjs' },
        { entry: path.join(ROOT, 'astro-node.ts'), out: path.join(OUT_DIR, 'astro-node.mjs'), label: 'astro-node.mjs' },
    ];

    const started = Date.now();
    await Promise.all(
        targets.map((t) =>
            esbuild.build({
                entryPoints: [t.entry],
                outfile: t.out,
                bundle: true,
                platform: 'node',
                format: 'esm',
                target: 'node22',
                packages: 'external',
                sourcemap: false,
                minifySyntax: true,
                minifyWhitespace: true,
                banner: { js: CJS_SHIM },
                logLevel: 'warning',
            })
        )
    );

    const ms = Date.now() - started;
    for (const t of targets) {
        const kb = (fs.statSync(t.out).size / 1024).toFixed(1);
        console.log(`  ✓ backend/bundle/${t.label} (${kb} KB)`);
    }
    console.log(`⚡ Server bundles built in ${ms}ms (single-PID zero-tsx runtime ready)`);
}

main().catch((err) => {
    console.error('[build-server] Failed:', err?.message || err);
    process.exit(1);
});
