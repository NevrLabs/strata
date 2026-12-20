/**
 * B3/K17+K21: a row without `source_commit` is refused before any directory is
 * created; the build step's environment is exactly the whitelist and a parent
 * canary reaches no environment, log line, receipt or scratch file.
 */
import { describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildEnvironment,
  buildStep,
  createScratch,
  defaultBuildId,
  installStep,
  prepareRow,
  runBuild,
  scrub,
} from '../../cli/build';
import { runCommand } from '../../cli/proc';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function git(dir: string, ...args: string[]): Promise<void> {
  const result = await runCommand(['git', '-C', dir, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
}

function allFiles(dir: string): string[] {
  const files: string[] = [];
  const visit = (path: string): void => {
    for (const name of readdirSync(path)) {
      const child = join(path, name);
      if (statSync(child).isDirectory()) visit(child);
      else files.push(child);
    }
  };
  visit(dir);
  return files;
}

describe('B3 build step boundaries', () => {
  it('K17 refuses a row without source_commit before any scratch exists', () => {
    const previousTmp = process.env.TMPDIR;
    const root = tempDir('strata-cli-build-k17-');
    process.env.TMPDIR = root;
    try {
      let threw = false;
      try {
        prepareRow({
          site: 'demo',
          source: '/tmp/whatever',
          source_commit: null,
          target: 'docker',
          runner: 'local',
        });
      } catch (error) {
        threw = true;
        expect(error instanceof Error ? error.message : '').toMatch(/source_commit/);
      }
      expect(threw).toBe(true);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('F1: the default build id is legal and unsafe ids are refused with the reason', () => {
    const id = defaultBuildId();
    expect(id).toMatch(/^local-\d{8}t\d{6}z-[0-9a-f]{8}$/);
    const prepared = prepareRow({
      site: 'demo',
      source: '/tmp/whatever',
      source_commit: 'a'.repeat(40),
      target: 'docker',
      runner: 'local',
      build_id: id,
    });
    expect(prepared.build_id).toBe(id);
    for (const bad of ['Local-20260101T010101Z-abcdef12', 'ci 1', '-x', 'a'.repeat(120)]) {
      let message = '';
      try {
        prepareRow({
          site: 'demo',
          source: '/tmp/whatever',
          source_commit: 'a'.repeat(40),
          target: 'docker',
          runner: 'local',
          build_id: bad,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/unsafe --build-id/);
    }
    let cloudflare = '';
    try {
      prepareRow({
        site: 'demo',
        source: '/tmp/whatever',
        source_commit: 'a'.repeat(40),
        target: 'cloudflare',
        runner: 'local',
      });
    } catch (error) {
      cloudflare = error instanceof Error ? error.message : String(error);
    }
    expect(cloudflare).toMatch(/D1 \(P1\)/);
  });

  it('runs the build step with exactly PATH, HOME, TMPDIR and STRATA_ADAPTER', async () => {
    const previousTmp = process.env.TMPDIR;
    const previousCanary = process.env.STRATA_TEST_CANARY;
    const root = tempDir('strata-cli-build-env-');
    process.env.TMPDIR = root;
    const canary = randomBytes(16).toString('hex');
    process.env.STRATA_TEST_CANARY = canary;
    const lines: string[] = [];
    let scratch = '';
    try {
      scratch = createScratch('test-env');
      mkdirSync(join(scratch, 'node_modules', 'astro', 'bin'), { recursive: true });
      writeFileSync(
        join(scratch, 'node_modules', 'astro', 'bin', 'astro.mjs'),
        [
          "import { writeFileSync } from 'node:fs';",
          "const record = { env: Object.fromEntries(Object.entries(Bun.env)), argv: process.argv, cwd: process.cwd() };",
          // F8: the record is written relative to the child's cwd, not HOME,
          // so an inherited HOME cannot hide it (the repaired (b)).
          "writeFileSync('env-record.json', JSON.stringify(record));",
          '',
        ].join('\n'),
      );
      await buildStep(scratch, 'bun', (line) => lines.push(line));
      const record = JSON.parse(readFileSync(join(scratch, 'env-record.json'), 'utf8')) as {
        env: Record<string, string>;
        argv: string[];
        cwd: string;
      };
      expect(Object.keys(record.env).sort()).toEqual(['HOME', 'PATH', 'STRATA_ADAPTER', 'TMPDIR']);
      expect(record.env.HOME).toBe(scratch);
      expect(record.env.TMPDIR).toBe(join(scratch, 'tmp'));
      expect(record.env.STRATA_ADAPTER).toBe('bun');
      expect(record.env.PATH).toBe(process.env.PATH);
      expect(record.cwd).toBe(scratch);
      expect(record.argv[record.argv.length - 1]).toBe('build');
      expect(record.argv.some((arg) => arg.endsWith('node_modules/astro/bin/astro.mjs'))).toBe(true);
      expect(JSON.stringify(record).includes(canary)).toBe(false);
      expect(lines.length).toBe(1);
      expect(lines.join('\n').includes(canary)).toBe(false);

      // A receipt for the same scratch carries no canary either.
      mkdirSync(join(scratch, 'dist', 'client', '_astro'), { recursive: true });
      mkdirSync(join(scratch, 'dist', 'server'), { recursive: true });
      mkdirSync(join(scratch, '.strata-build'), { recursive: true });
      writeFileSync(
        join(scratch, '.strata-build', 'account.json'),
        JSON.stringify([
          'client/_astro/a.js',
          'client/_headers',
          'client/index.html',
          'server/entry.mjs',
        ]),
      );
      writeFileSync(join(scratch, 'dist', 'server', 'entry.mjs'), 'export const entry = 1;\n');
      writeFileSync(join(scratch, 'dist', 'client', '_headers'), '/_astro/*\n');
      writeFileSync(join(scratch, 'dist', 'client', '_astro', 'a.js'), 'console.log(1);\n');
      writeFileSync(join(scratch, 'dist', 'client', 'index.html'), '<!doctype html>\n');
      writeFileSync(join(scratch, 'node_modules', 'astro', 'package.json'), '{"version":"7.5.1"}\n');
      mkdirSync(join(scratch, 'node_modules', '@nevrlabs', 'strata'), { recursive: true });
      writeFileSync(
        join(scratch, 'node_modules', '@nevrlabs', 'strata', 'package.json'),
        '{"name":"@nevrlabs/strata","version":"0.0.0"}\n',
      );
      const { receipt } = await import('../../cli/artifact');
      receipt({
        dist: join(scratch, 'dist'),
        scratch,
        buildId: 'test-env',
        site: 'demo',
        commit: 'b'.repeat(40),
        mode: 'server',
        target: 'docker',
        adapter: 'bun',
      });
      for (const file of allFiles(scratch)) {
        const text = readFileSync(file, 'utf8');
        if (text.includes(canary)) throw new Error(`canary leaked into ${file}`);
      }
      expect(readFileSync(join(scratch, 'receipt.json'), 'utf8').includes(canary)).toBe(false);
    } finally {
      if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      if (previousCanary === undefined) delete process.env.STRATA_TEST_CANARY;
      else process.env.STRATA_TEST_CANARY = previousCanary;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('F8: a scrubbed child error tail carries no environment value', () => {
    const previous = process.env.STRATA_TEST_CANARY;
    const canary = randomBytes(16).toString('hex');
    process.env.STRATA_TEST_CANARY = canary;
    try {
      const tail = scrub(`fatal: refused ${canary} and more`);
      expect(tail.includes(canary)).toBe(false);
      expect(tail).toContain('[redacted]');
    } finally {
      if (previous === undefined) delete process.env.STRATA_TEST_CANARY;
      else process.env.STRATA_TEST_CANARY = previous;
    }
  });

  it('runs install with the fixed frozen/no-scripts/no-env-file argv', async () => {
    const previousTmp = process.env.TMPDIR;
    const previousPath = process.env.PATH;
    const root = tempDir('strata-cli-build-install-');
    const fakeBin = tempDir('strata-cli-build-fakebin-');
    process.env.TMPDIR = root;
    process.env.PATH = `${fakeBin}:${previousPath ?? ''}`;
    let scratch = '';
    try {
      const fakeBun = join(fakeBin, 'bun');
      writeFileSync(
        fakeBun,
        [
          '#!/bin/sh',
          'printf "%s\\n" "$@" > "$HOME/install-argv.txt"',
          'printf "%s" "${STRATA_ADAPTER:-}" > "$HOME/install-adapter.txt"',
          'exit 0',
          '',
        ].join('\n'),
      );
      chmodSync(fakeBun, 0o755);
      scratch = createScratch('test-install');
      const lines: string[] = [];
      await installStep(scratch, 'bun', (line) => lines.push(line));
      expect(readFileSync(join(scratch, 'install-argv.txt'), 'utf8').trim().split('\n')).toEqual([
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
        '--no-env-file',
      ]);
      expect(readFileSync(join(scratch, 'install-adapter.txt'), 'utf8')).toBe('bun');
      expect(lines).toEqual(['install: ok (rc=0, frozen lockfile, no lifecycle scripts)']);
      expect(buildEnvironment(scratch, 'bun').STRATA_ADAPTER).toBe('bun');
    } finally {
      if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
      process.env.PATH = previousPath;
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('N5: removes a planted build account before the build runs', async () => {
    const previousTmp = process.env.TMPDIR;
    const root = tempDir('strata-cli-build-account-');
    process.env.TMPDIR = root;
    let scratch = '';
    try {
      scratch = createScratch('test-account');
      mkdirSync(join(scratch, 'node_modules', 'astro', 'bin'), { recursive: true });
      mkdirSync(join(scratch, '.strata-build'), { recursive: true });
      writeFileSync(join(scratch, '.strata-build', 'account.json'), JSON.stringify(['client/stray.txt']));
      writeFileSync(
        join(scratch, 'node_modules', 'astro', 'bin', 'astro.mjs'),
        [
          "import { mkdirSync, writeFileSync } from 'node:fs';",
          "mkdirSync('dist/client', { recursive: true });",
          "writeFileSync('dist/client/stray.txt', 'stray\\n');",
          '',
        ].join('\n'),
      );
      await buildStep(scratch, 'bun', () => undefined);
      expect(existsSync(join(scratch, '.strata-build'))).toBe(false);
      const { verify } = await import('../../cli/artifact');
      const found = verify(join(scratch, 'dist'), 'server');
      const missing = found.find((refusal) => refusal.reason === 'build account is missing');
      if (!missing) throw new Error(`the planted account survived: ${JSON.stringify(found)}`);
    } finally {
      if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes its scratch when a step refuses', async () => {
    const previousTmp = process.env.TMPDIR;
    const root = tempDir('strata-cli-build-cleanup-');
    const repo = tempDir('strata-cli-build-repo-');
    process.env.TMPDIR = root;
    try {
      writeFileSync(join(repo, 'package.json'), '{"name":"demo","private":true}\n');
      await git(repo, 'init', '-q');
      await git(repo, 'add', '-A');
      await git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init');
      const head = (await runCommand(['git', '-C', repo, 'rev-parse', 'HEAD'])).stdout.trim();
      let message = '';
      try {
        await runBuild({
          site: 'demo',
          source: repo,
          source_commit: head,
          target: 'docker',
          runner: 'local',
          mode: 'server',
          build_id: 'cleanup-test',
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/bun\.lock/);
      expect(readdirSync(root).filter((name) => name.startsWith('strata-build.'))).toEqual([]);
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      rmSync(repo, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
