/**
 * B3/K21: artifact verification refuses every planted defect with its path and
 * reason, accepts a clean server artifact, and writes a receipt with no
 * environment value.
 */
import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { receipt, verify, witness } from '../../cli/artifact';

const ASSETS = ['/_headers', '/_astro/a.js', '/index.html'];

function cleanDist(): string {
  const root = mkdtempSync(join(tmpdir(), 'strata-cli-artifact-'));
  const client = join(root, 'client');
  const server = join(root, 'server');
  mkdirSync(join(client, '_astro'), { recursive: true });
  mkdirSync(join(server, 'chunks'), { recursive: true });
  const manifest = {
    rootDir: '../',
    srcDir: '../src/',
    cacheDir: '../.astro/',
    outDir: '../dist/',
    publicDir: '../public/',
    buildClientDir: '../client/',
    buildServerDir: './',
    assetsDir: '_astro',
    trailingSlash: 'ignore',
    buildFormat: 'directory',
    compressHTML: true,
    serverLike: true,
    middlewareMode: 'edge',
    adapterName: 'strata-bun',
    assets: ASSETS,
    base: '/',
  };
  writeFileSync(
    join(server, 'entry.mjs'),
    [
      "import { deserializeManifest as _deserializeManifest } from 'astro/app/manifest';",
      "import { helper } from './chunks/app.mjs';",
      `const _manifest = _deserializeManifest((${JSON.stringify(manifest)}), undefined, import.meta.url);`,
      'export { _manifest, helper };',
      '',
    ].join('\n'),
  );
  writeFileSync(join(server, 'chunks', 'app.mjs'), 'export const helper = 1;\n');
  writeFileSync(join(client, '_headers'), '/_astro/*\n  X-Content-Type-Options: nosniff\n');
  writeFileSync(join(client, '_astro', 'a.js'), 'console.log(1);\n');
  writeFileSync(join(client, 'index.html'), '<!doctype html>\n');
  return root;
}

function reasons(dist: string): Array<{ path: string; reason: string }> {
  return verify(dist, 'server');
}

describe('B3/K21 artifact verification', () => {
  it('accepts a clean server artifact built from the manifest account', () => {
    const dist = cleanDist();
    try {
      expect(reasons(dist)).toEqual([]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('refuses every planted defect with its path and reason', () => {
    const cases: Array<{ name: string; plant: (root: string) => void; path: string; reason: RegExp }> = [
      {
        name: '.env',
        plant: (root) => writeFileSync(join(root, 'client', '.env'), 'SECRET=1\n'),
        path: 'client/.env',
        reason: /environment file/,
      },
      {
        name: '.dev.vars',
        plant: (root) => writeFileSync(join(root, 'client', '.dev.vars'), 'SECRET=1\n'),
        path: 'client/.dev.vars',
        reason: /environment file/,
      },
      {
        name: '_strata path',
        plant: (root) => {
          mkdirSync(join(root, 'client', '_strata'), { recursive: true });
          writeFileSync(join(root, 'client', '_strata', 'x'), 'x\n');
        },
        path: 'client/_strata/x',
        reason: /reserved \/_strata/,
      },
      {
        name: 'stray client file',
        plant: (root) => writeFileSync(join(root, 'client', 'stray.txt'), 'stray\n'),
        path: 'client/stray.txt',
        reason: /not accounted for by the build manifest/,
      },
      {
        name: 'stray server file',
        plant: (root) => writeFileSync(join(root, 'server', 'stray.mjs'), 'export const stray = 1;\n'),
        path: 'server/stray.mjs',
        reason: /not accounted for by the build manifest/,
      },
      {
        name: 'symlink',
        plant: (root) => symlinkSync('_astro/a.js', join(root, 'client', 'link.js')),
        path: 'client/link.js',
        reason: /symlink/,
      },
      {
        name: 'source map',
        plant: (root) => writeFileSync(join(root, 'client', 'a.js.map'), '{}\n'),
        path: 'client/a.js.map',
        reason: /source map/,
      },
    ];
    for (const item of cases) {
      const dist = cleanDist();
      try {
        item.plant(dist);
        const found = reasons(dist);
        const hit = found.find((refusal) => refusal.path === item.path);
        if (!hit) throw new Error(`${item.name}: no refusal for ${item.path}: ${JSON.stringify(found)}`);
        expect(hit.reason).toMatch(item.reason);
      } finally {
        rmSync(dist, { recursive: true, force: true });
      }
    }
  });

  it('writes the witness at /_strata/build-id and refuses it before witness when planted', () => {
    const dist = cleanDist();
    try {
      witness(dist, 'build-abc');
      expect(readFileSync(join(dist, 'client', '_strata', 'build-id'), 'utf8')).toBe('build-abc');
      const found = reasons(dist);
      const hit = found.find((refusal) => refusal.path === 'client/_strata/build-id');
      if (!hit) throw new Error(`witness was not refused once present: ${JSON.stringify(found)}`);
      expect(hit.reason).toMatch(/reserved \/_strata/);
      // A second witness write with an unsafe id is refused.
      let threw = false;
      try {
        witness(dist, '../escape');
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('writes a receipt with pins and checksums and no environment value', () => {
    const dist = cleanDist();
    const scratch = mkdtempSync(join(tmpdir(), 'strata-cli-receipt-'));
    const canary = 'b3-receipt-canary-0123456789abcdef';
    const previous = process.env.STRATA_RECEIPT_CANARY;
    process.env.STRATA_RECEIPT_CANARY = canary;
    try {
      witness(dist, 'receipt-build-1');
      mkdirSync(join(scratch, 'node_modules', 'astro'), { recursive: true });
      writeFileSync(join(scratch, 'node_modules', 'astro', 'package.json'), '{"version":"7.5.1"}\n');
      const result = receipt({
        dist,
        scratch,
        buildId: 'receipt-build-1',
        site: 'demo',
        commit: 'a'.repeat(40),
        mode: 'server',
        target: 'docker',
      });
      expect(result.build_id).toBe('receipt-build-1');
      expect(result.site).toBe('demo');
      expect(result.commit).toBe('a'.repeat(40));
      expect(result.mode).toBe('server');
      expect(result.target).toBe('docker');
      expect(result.adapter).toBe('strata-bun');
      expect(result.package.version).toBe('0.0.0');
      expect(result.pins.astro).toBe('7.5.1');
      expect(result.pins.bun).toBe(Bun.version);
      expect(result.checksums.files).toBeGreaterThan(0);
      expect(result.checksums.sha256).toHaveLength(64);
      const written = readFileSync(join(scratch, 'receipt.json'), 'utf8');
      expect(written).toContain('"build_id": "receipt-build-1"');
      expect(written.includes(canary)).toBe(false);
      expect(JSON.stringify(result).includes(canary)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.STRATA_RECEIPT_CANARY;
      else process.env.STRATA_RECEIPT_CANARY = previous;
      rmSync(scratch, { recursive: true, force: true });
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
