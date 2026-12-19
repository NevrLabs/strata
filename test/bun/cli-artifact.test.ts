/**
 * B3/K21: artifact verification refuses every planted defect with its path and
 * reason against the build's own account, accepts a clean server artifact, and
 * writes a receipt with no environment value.
 */
import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { receipt, verify, witness } from '../../cli/artifact';

const ASSETS = ['client/_headers', 'client/_astro/a.js', 'client/index.html', 'server/chunks/app.mjs', 'server/entry.mjs'];

function cleanDist(): { base: string; dist: string } {
  const base = mkdtempSync(join(tmpdir(), 'strata-cli-artifact-'));
  const dist = join(base, 'dist');
  const client = join(dist, 'client');
  const server = join(dist, 'server');
  mkdirSync(join(client, '_astro'), { recursive: true });
  mkdirSync(join(server, 'chunks'), { recursive: true });
  writeFileSync(
    join(server, 'entry.mjs'),
    [
      'export const helper = 1;',
      "const config = { trailingSlash: 'ignore', assets: ['/index.html'] };",
      'export { config };',
      '',
    ].join('\n'),
  );
  writeFileSync(join(server, 'chunks', 'app.mjs'), 'export const helper = 1;\n');
  writeFileSync(join(client, '_headers'), '/_astro/*\n  X-Content-Type-Options: nosniff\n');
  writeFileSync(join(client, '_astro', 'a.js'), 'console.log(1);\n');
  writeFileSync(join(client, 'index.html'), '<!doctype html>\n');
  mkdirSync(join(base, '.strata-build'), { recursive: true });
  writeFileSync(join(base, '.strata-build', 'account.json'), `${JSON.stringify(ASSETS, null, 2)}\n`);
  return { base, dist };
}

function reasons(dist: string): Array<{ path: string; reason: string }> {
  return verify(dist, 'server');
}

describe('B3/K21 artifact verification', () => {
  it('accepts a clean server artifact built from the build account', () => {
    const { base, dist } = cleanDist();
    try {
      expect(reasons(dist)).toEqual([]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses every planted defect with its path and reason', () => {
    const cases: Array<{ name: string; plant: (root: string) => void; path: string; reason: RegExp }> = [
      {
        name: '.env',
        plant: (root) => writeFileSync(join(root, 'dist', 'client', '.env'), 'SECRET=1\n'),
        path: 'client/.env',
        reason: /environment file/,
      },
      {
        name: '.dev.vars',
        plant: (root) => writeFileSync(join(root, 'dist', 'client', '.dev.vars'), 'SECRET=1\n'),
        path: 'client/.dev.vars',
        reason: /environment file/,
      },
      {
        name: '_strata path',
        plant: (root) => {
          mkdirSync(join(root, 'dist', 'client', '_strata'), { recursive: true });
          writeFileSync(join(root, 'dist', 'client', '_strata', 'x'), 'x\n');
        },
        path: 'client/_strata/x',
        reason: /reserved \/_strata/,
      },
      {
        name: 'stray client file',
        plant: (root) => writeFileSync(join(root, 'dist', 'client', 'stray.txt'), 'stray\n'),
        path: 'client/stray.txt',
        reason: /not accounted for by the build account/,
      },
      {
        name: 'stray server file',
        plant: (root) => writeFileSync(join(root, 'dist', 'server', 'stray.mjs'), 'export const stray = 1;\n'),
        path: 'server/stray.mjs',
        reason: /not accounted for by the build account/,
      },
      {
        // R1 blocker 2: the client asset /index.html must not authorize a
        // server file of the same name.
        name: 'unimported server/index.html',
        plant: (root) => writeFileSync(join(root, 'dist', 'server', 'index.html'), '<!doctype html>\n'),
        path: 'server/index.html',
        reason: /not accounted for by the build account/,
      },
      {
        // R1 blocker 2: a name that is a substring of server bundle text.
        name: 'server/ignore (substring of trailingSlash)',
        plant: (root) => writeFileSync(join(root, 'dist', 'server', 'ignore'), 'ignore\n'),
        path: 'server/ignore',
        reason: /not accounted for by the build account/,
      },
      {
        name: 'database file under dist',
        plant: (root) => writeFileSync(join(root, 'dist', 'client', 'site.sqlite'), 'db\n'),
        path: 'client/site.sqlite',
        reason: /database file/,
      },
      {
        name: 'private fixture',
        plant: (root) => {
          mkdirSync(join(root, 'dist', 'client', 'test', 'fixtures'), { recursive: true });
          writeFileSync(join(root, 'dist', 'client', 'test', 'fixtures', 'private.txt'), 'private\n');
        },
        path: 'client/test/fixtures/private.txt',
        reason: /private fixture/,
      },
      {
        name: 'symlink',
        plant: (root) => symlinkSync('_astro/a.js', join(root, 'dist', 'client', 'link.js')),
        path: 'client/link.js',
        reason: /symlink/,
      },
      {
        name: 'source map',
        plant: (root) => writeFileSync(join(root, 'dist', 'client', 'a.js.map'), '{}\n'),
        path: 'client/a.js.map',
        reason: /source map/,
      },
    ];
    for (const item of cases) {
      const { base, dist } = cleanDist();
      try {
        item.plant(base);
        const found = reasons(dist);
        const hit = found.find((refusal) => refusal.path === item.path);
        if (!hit) throw new Error(`${item.name}: no refusal for ${item.path}: ${JSON.stringify(found)}`);
        expect(hit.reason).toMatch(item.reason);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    }
  });

  it('collects every refusal before failing and names the environment reason', () => {
    const { base, dist } = cleanDist();
    try {
      writeFileSync(join(dist, 'client', '.env'), 'SECRET=1\n');
      writeFileSync(join(dist, 'client', 'stray.txt'), 'stray\n');
      writeFileSync(join(dist, 'client', 'app.db'), 'db\n');
      const found = reasons(dist);
      const env = found.find((refusal) => refusal.path === 'client/.env');
      const stray = found.find((refusal) => refusal.path === 'client/stray.txt');
      const db = found.find((refusal) => refusal.path === 'client/app.db');
      if (!env || !stray || !db) throw new Error(`missing refusals: ${JSON.stringify(found)}`);
      expect(env.reason).toMatch(/environment file/);
      expect(env.reason).not.toMatch(/accounted/);
      expect(stray.reason).toMatch(/not accounted for by the build account/);
      expect(db.reason).toMatch(/database file/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses a missing build account (fail closed)', () => {
    const { base, dist } = cleanDist();
    try {
      rmSync(join(base, '.strata-build'), { recursive: true, force: true });
      const found = reasons(dist);
      const hit = found.find((refusal) => refusal.path === '.strata-build/account.json');
      if (!hit) throw new Error(`missing account was not refused: ${JSON.stringify(found)}`);
      expect(hit.reason).toMatch(/build account is missing/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses a linked dist root before reading any descendant', () => {
    const { base } = cleanDist();
    try {
      const real = join(base, 'real-dist');
      mkdirSync(real);
      const linked = join(base, 'linked');
      mkdirSync(linked);
      symlinkSync(real, join(linked, 'dist'));
      let message = '';
      try {
        verify(join(linked, 'dist'), 'server');
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/symlink|not a directory/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('writes the witness at /_strata/build-id and refuses it before witness when planted', () => {
    const { base, dist } = cleanDist();
    try {
      witness(dist, 'build-abc', base);
      expect(readFileSync(join(dist, 'client', '_strata', 'build-id'), 'utf8')).toBe('build-abc');
      const found = reasons(dist);
      const hit = found.find((refusal) => refusal.path === 'client/_strata/build-id');
      if (!hit) throw new Error(`witness was not refused once present: ${JSON.stringify(found)}`);
      expect(hit.reason).toMatch(/reserved \/_strata/);
      // Exclusive and non-following: a second write is refused, and an unsafe id is refused.
      let threw = false;
      try {
        witness(dist, 'build-abc', base);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      threw = false;
      try {
        witness(dist, '../escape', base);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('refuses a linked witness target before creating anything', () => {
    const { base, dist } = cleanDist();
    const outside = mkdtempSync(join(tmpdir(), 'strata-witness-outside-'));
    try {
      symlinkSync(outside, join(dist, 'client', '_strata'));
      let message = '';
      try {
        witness(dist, 'build-abc', base);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/symlink/);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('writes a receipt with the site package, pins and checksums and no environment value', () => {
    const { base, dist } = cleanDist();
    const scratch = mkdtempSync(join(tmpdir(), 'strata-cli-receipt-'));
    const canary = 'b3-receipt-canary-0123456789abcdef';
    const previous = process.env.STRATA_RECEIPT_CANARY;
    process.env.STRATA_RECEIPT_CANARY = canary;
    try {
      witness(dist, 'receipt-build-1', base);
      mkdirSync(join(scratch, 'node_modules', 'astro'), { recursive: true });
      writeFileSync(join(scratch, 'node_modules', 'astro', 'package.json'), '{"version":"7.5.1"}\n');
      mkdirSync(join(scratch, 'node_modules', '@nevrlabs', 'strata'), { recursive: true });
      writeFileSync(
        join(scratch, 'node_modules', '@nevrlabs', 'strata', 'package.json'),
        '{"name":"@nevrlabs/strata","version":"9.9.9"}\n',
      );
      const result = receipt({
        dist,
        scratch,
        buildId: 'receipt-build-1',
        site: 'demo',
        commit: 'a'.repeat(40),
        mode: 'server',
        target: 'docker',
        adapter: 'bun',
      });
      expect(result.build_id).toBe('receipt-build-1');
      expect(result.site).toBe('demo');
      expect(result.commit).toBe('a'.repeat(40));
      expect(result.mode).toBe('server');
      expect(result.target).toBe('docker');
      expect(result.adapter).toBe('bun');
      // F4: the receipt names the site's installed package, not the invoking CLI.
      expect(result.package.name).toBe('@nevrlabs/strata');
      expect(result.package.version).toBe('9.9.9');
      expect(result.pins.astro).toBe('7.5.1');
      expect(result.pins.bun).toBe(Bun.version);
      expect(result.checksums.files).toBeGreaterThan(0);
      expect(result.checksums.sha256).toHaveLength(64);
      const written = readFileSync(join(scratch, 'receipt.json'), 'utf8');
      expect(written).toContain('"build_id": "receipt-build-1"');
      expect(written.includes(canary)).toBe(false);
      expect(JSON.stringify(result).includes(canary)).toBe(false);

      // A missing adapter is a refusal, never a default.
      let message = '';
      try {
        receipt({
          dist,
          scratch,
          buildId: 'receipt-build-2',
          site: 'demo',
          commit: 'a'.repeat(40),
          mode: 'server',
          target: 'docker',
          adapter: '',
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/STRATA_ADAPTER/);
    } finally {
      if (previous === undefined) delete process.env.STRATA_RECEIPT_CANARY;
      else process.env.STRATA_RECEIPT_CANARY = previous;
      rmSync(scratch, { recursive: true, force: true });
      rmSync(base, { recursive: true, force: true });
    }
  });
});
