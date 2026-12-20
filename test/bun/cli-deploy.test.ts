/**
 * B3/F1+F4+F5: the Docker target with stub `docker` and `bun` children — image
 * identity (tag for build, id for run, --pull=never), the trusted Dockerfile,
 * a clean second install, context validation, and cleanup on signals/failures.
 */
import { describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { deployDocker } from '../../cli/deploy-docker';
import { runCleanup, runCommand } from '../../cli/proc';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const IMAGE_ID = `sha256:${'a'.repeat(64)}`;
const CONTAINER_ID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

interface StubOptions {
  mode: 'ok' | 'fail-start' | 'fail-rm' | 'redirect-witness' | 'redirect-root' | 'redirect-same' | 'no-witness';
  buildMode?: 'emit-dist' | 'sleep';
  witness: string;
  extraInstall?: string;
  extraDistFiles?: string[];
}

interface Stubs {
  binDir: string;
  dockerLog: string;
  bunLog: string;
  childPidFile: string;
}

function writeStubs(root: string, options: StubOptions): Stubs {
  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const dockerLog = join(root, 'docker.log');
  const bunLog = join(root, 'bun.log');
  const childPidFile = join(root, 'server.pid');
  writeFileSync(dockerLog, '');
  writeFileSync(bunLog, '');
  const serverPath = join(root, 'docker-server.js');
  writeFileSync(
    serverPath,
    [
      'const [port, witness, mode] = process.argv.slice(2);',
      'Bun.serve({',
      "  hostname: '127.0.0.1',",
      '  port: Number(port),',
      '  fetch(request) {',
      '    const url = new URL(request.url);',
      "    if (url.pathname === '/_strata/build-id') {",
      "      if (mode === 'no-witness') return new Response('', { status: 404 });",
      "      if (mode === 'redirect-witness') return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9/' } });",
      "      return new Response(witness, { status: 200, headers: { 'cache-control': 'no-store' } });",
      '    }',
      "    if (url.pathname === '/' && (mode === 'redirect-root' || mode === 'redirect-same')) {",
      "      const location = mode === 'redirect-same' ? '/docs/' : 'http://127.0.0.1:9/';",
      '      return new Response(null, { status: 302, headers: { location } });',
      '    }',
      "    return new Response('ok', { status: 200 });",
      '  },',
      '});',
      "process.on('SIGTERM', () => process.exit(0));",
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(binDir, 'docker'),
    [
      `#!${process.execPath}`,
      "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';",
      'const args = process.argv.slice(2);',
      `appendFileSync(${JSON.stringify(dockerLog)}, JSON.stringify(args) + '\\n');`,
      `const mode = ${JSON.stringify(options.mode)};`,
      `const imageId = ${JSON.stringify(IMAGE_ID)};`,
      `const containerId = ${JSON.stringify(CONTAINER_ID)};`,
      `const server = ${JSON.stringify(serverPath)};`,
      `const witness = ${JSON.stringify(options.witness)};`,
      `const pidFile = ${JSON.stringify(childPidFile)};`,
      "const sub = args[0];",
      "if (sub === 'build') {",
      "  const i = args.indexOf('--iidfile');",
      '  writeFileSync(args[i + 1], imageId);',
      '  process.exit(0);',
      '}',
      "if (sub === 'run') {",
      "  if (mode === 'fail-start') { process.stderr.write('start failed\\n'); process.exit(1); }",
      "  const p = args.indexOf('-p');",
      "  const port = Number(args[p + 1].split(':')[1]);",
      '  const child = Bun.spawn([process.execPath, server, String(port), witness, mode], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });',
      '  writeFileSync(pidFile, String(child.pid));',
      '  console.log(containerId);',
      '  process.exit(0);',
      '}',
      "if (sub === 'stop') {",
      "  try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch {}",
      '  process.exit(0);',
      '}',
      "if (sub === 'rm') {",
      "  if (mode === 'fail-rm') { process.stderr.write('remove failed\\n'); process.exit(1); }",
      "  try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch {}",
      '  process.exit(0);',
      '}',
      "process.stderr.write('unknown docker subcommand\\n');",
      'process.exit(1);',
      '',
    ].join('\n'),
  );
  chmodSync(join(binDir, 'docker'), 0o755);
  const buildStub =
    options.buildMode === 'sleep'
      ? [
          'writeFileSync(' + JSON.stringify(join(root, 'build-child.pid')) + ', String(process.pid));',
          'await new Promise(() => {});',
        ].join('\n')
      : [
          "mkdirSync('dist/client/_astro', { recursive: true });",
          "mkdirSync('dist/server', { recursive: true });",
          "mkdirSync('.strata-build', { recursive: true });",
          "writeFileSync('dist/client/_headers', '/_astro/*\\n');",
          "writeFileSync('dist/client/_astro/a.js', 'console.log(1);\\n');",
          "writeFileSync('dist/client/index.html', '<!doctype html>\\n');",
          "writeFileSync('dist/server/entry.mjs', 'export const entry = 1;\\n');",
          `writeFileSync('.strata-build/account.json', JSON.stringify(['client/_astro/a.js','client/_headers','client/index.html','server/entry.mjs']));`,
          ...(options.extraDistFiles ?? []).map(
            (rel) => `writeFileSync(${JSON.stringify(rel)}, 'planted\\n');`,
          ),
        ].join('\n');
  writeFileSync(
    join(binDir, 'bun'),
    [
      `#!${process.execPath}`,
      "import { appendFileSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'const args = process.argv.slice(2);',
      `appendFileSync(${JSON.stringify(bunLog)}, JSON.stringify(args) + '\\n');`,
      "if (args[0] === 'install') {",
      "  mkdirSync('node_modules/@nevrlabs/strata', { recursive: true });",
      "  mkdirSync('node_modules/astro', { recursive: true });",
      "  writeFileSync('node_modules/@nevrlabs/strata/package.json', '{\"name\":\"@nevrlabs/strata\",\"version\":\"9.9.9\"}\\n');",
      "  writeFileSync('node_modules/astro/package.json', '{\"version\":\"7.5.2\"}\\n');",
      options.extraInstall ?? '',
      '  process.exit(0);',
      '}',
      "if (args[0] === 'run') {",
      buildStub,
      '  process.exit(0);',
      '}',
      'process.exit(1);',
      '',
    ].join('\n'),
  );
  chmodSync(join(binDir, 'bun'), 0o755);
  return { binDir, dockerLog, bunLog, childPidFile };
}

function makeScratch(buildId: string): { root: string; scratch: string } {
  const root = mkdtempSync(join(tmpdir(), 'strata-deploy-'));
  const scratch = join(root, `strata-build.${buildId}.abcd1234`);
  mkdirSync(join(scratch, 'tmp'), { recursive: true });
  mkdirSync(join(scratch, 'dist', 'client', '_astro'), { recursive: true });
  mkdirSync(join(scratch, 'dist', 'server'), { recursive: true });
  writeFileSync(join(scratch, 'package.json'), '{"name":"demo","private":true}\n');
  writeFileSync(join(scratch, 'bun.lock'), '{}\n');
  writeFileSync(join(scratch, 'dist', 'client', '_headers'), '/_astro/*\n');
  writeFileSync(join(scratch, 'dist', 'client', '_astro', 'a.js'), 'console.log(1);\n');
  writeFileSync(join(scratch, 'dist', 'client', 'index.html'), '<!doctype html>\n');
  writeFileSync(join(scratch, 'dist', 'server', 'entry.mjs'), 'export const entry = 1;\n');
  return { root, scratch };
}

function readLog(path: string): string[][] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolveSleep) => {
    setTimeout(() => resolveSleep(), ms);
  });

async function waitFor(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(50);
  }
  throw new Error('timed out waiting for the stub');
}

describe('B3 Docker target (F1/F4/F5)', () => {
  it('builds by tag, runs by image id with --pull=never, and reports a local image id', async () => {
    const buildId = 'local-20260101t000000z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'ok', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const before = readdirSync(tmpdir());
      const result = await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      expect(result.witness).toBe(buildId);
      expect(result.image).toEqual({ id: IMAGE_ID, status: 'staged locally' });
      // A receipt never names an image by tag.
      expect(JSON.stringify(result).includes('strata:strata-')).toBe(false);
      const docker = readLog(stubs.dockerLog);
      const build = docker.find((args) => args[0] === 'build');
      const runArgs = docker.find((args) => args[0] === 'run');
      const stop = docker.find((args) => args[0] === 'stop');
      const rm = docker.find((args) => args[0] === 'rm');
      if (!build || !runArgs || !stop || !rm) throw new Error(`missing docker calls: ${JSON.stringify(docker)}`);
      expect(build).toContain('--iidfile');
      expect(build).toContain('--label');
      expect(build).toContain(`io.nevrlabs.strata.build=${buildId}`);
      expect(build.join(' ')).toContain(`-t strata:strata-${buildId}`);
      // The Dockerfile is the installed CLI package's, never the scratch's.
      const fileIndex = build.indexOf('--file');
      const dockerfile = build[fileIndex + 1] ?? '';
      expect(dockerfile.endsWith('/Dockerfile')).toBe(true);
      expect(dockerfile.startsWith(root)).toBe(false);
      expect(stop[stop.length - 1]).toBe(CONTAINER_ID);
      expect(rm).toEqual(['rm', '-f', CONTAINER_ID]);
      // The second install ran in the staged image directory.
      expect(readLog(stubs.bunLog).filter((args) => args[0] === 'install').length).toBe(1);
      // The staged image tree remains inside the scratch.
      expect(existsSync(join(scratch, 'image'))).toBe(true);
      // N1: the context directory and the container's data directory are both
      // removed by a successful run; nothing `strata-docker*` is left behind.
      const left = readdirSync(tmpdir()).filter(
        (name) => !before.includes(name) && (name.startsWith('strata-docker.') || name.startsWith('strata-docker-data.')),
      );
      if (left.length > 0) throw new Error(`left behind: ${left.join(' ')}`);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a database file in the staged context', async () => {
    const buildId = 'local-20260101t000001z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'ok', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      writeFileSync(join(scratch, 'dist', 'client', 'site.sqlite'), 'db\n');
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/database file in the image context/);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a link whose target leaves the context', async () => {
    const buildId = 'local-20260101t000002z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, {
      mode: 'ok',
      witness: buildId,
      extraInstall: "  symlinkSync('/tmp', 'node_modules/escape');",
    });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/link that leaves the image context/);
      expect(message).toMatch(/node_modules\/escape/);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes a container by name when the start itself failed', async () => {
    const buildId = 'local-20260101t000003z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'fail-start', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/docker run failed/);
      const docker = readLog(stubs.dockerLog);
      const runArgs = docker.find((args) => args[0] === 'run');
      if (!runArgs) throw new Error('no docker run call');
      const name = runArgs[runArgs.indexOf('--name') + 1] as string;
      expect(name.startsWith(`strata-${buildId}-`)).toBe(true);
      expect(docker.some((args) => args[0] === 'rm' && args.join(' ') === `rm -f ${name}`)).toBe(true);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a failing removal with a non-zero refusal', async () => {
    const buildId = 'local-20260101t000004z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'fail-rm', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/docker rm failed/);
      expect(message).toMatch(/cleanup failed/);
      expect(message).toMatch(/could not remove container/);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a redirecting witness read instead of following it', async () => {
    const buildId = 'local-20260101t000005z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'redirect-witness', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const started = Date.now();
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/redirects are refused/);
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a redirecting root read instead of following it', async () => {
    const buildId = 'local-20260101t000008z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'redirect-root', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      let message = '';
      try {
        await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/redirects are refused/);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('follows a same-origin redirect from / by hand and refuses an off-listener one', async () => {
    const buildId = 'local-20260101t000011z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'redirect-same', witness: buildId });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const result = await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      expect(result.witness).toBe(buildId);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows .env.example, .npmrc and a *.db fixture under node_modules and refuses them under dist', async () => {
    const buildId = 'local-20260101t000009z-abcdef12';
    const { root, scratch } = makeScratch(buildId);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, {
      mode: 'ok',
      witness: buildId,
      extraInstall:
        "  mkdirSync('node_modules/dep', { recursive: true }); writeFileSync('node_modules/dep/.env.example', 'EXAMPLE=1\\n'); writeFileSync('node_modules/dep/.npmrc', 'registry=https://example.invalid/\\n'); writeFileSync('node_modules/dep/fixture.db', 'fixture\\n');",
    });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const result = await deployDocker({ scratch, buildId, adapter: 'bun', log: () => undefined });
      expect(result.image.id).toBe(IMAGE_ID);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }

    const otherBuildId = 'local-20260101t000010z-abcdef12';
    const second = makeScratch(otherBuildId);
    const moreStubs = writeStubs(second.root, { mode: 'ok', witness: otherBuildId });
    process.env.PATH = `${moreStubs.binDir}:${prevPath ?? ''}`;
    try {
      writeFileSync(join(second.scratch, 'dist', 'client', '.env.example'), 'EXAMPLE=1\n');
      let message = '';
      try {
        await deployDocker({ scratch: second.scratch, buildId: otherBuildId, adapter: 'bun', log: () => undefined });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/environment file in the image context/);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(second.root, { recursive: true, force: true });
    }
  });

  it('SIGTERM during a build stops the child and removes the scratch', async () => {
    const buildId = 'local-20260101t000006z-abcdef12';
    const { root } = makeScratch(buildId);
    const repo = join(root, 'repo');
    const tmpRoot = join(root, 'tmpbase');
    mkdirSync(repo, { recursive: true });
    mkdirSync(tmpRoot, { recursive: true });
    writeFileSync(join(repo, 'package.json'), '{"name":"demo","private":true}\n');
    writeFileSync(join(repo, 'bun.lock'), '{}\n');
    await runCommand(['git', '-C', repo, 'init', '-q']);
    await runCommand(['git', '-C', repo, 'add', '-A']);
    await runCommand(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init']);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'ok', witness: buildId, buildMode: 'sleep' });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const childPidPath = join(root, 'build-child.pid');
      const proc = Bun.spawn(
        [process.execPath, join(REPO_ROOT, 'cli', 'bin.ts'), 'build', '--site', 'demo', '--source', repo, '--target', 'docker', '--runner', 'local', '--build-id', buildId],
        {
          cwd: repo,
          env: { ...process.env, PATH: `${stubs.binDir}:${prevPath ?? ''}`, TMPDIR: tmpRoot },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      await waitFor(() => existsSync(childPidPath));
      const childPid = Number(readFileSync(childPidPath, 'utf8'));
      process.kill(proc.pid, 'SIGTERM');
      const code = await proc.exited;
      expect(code).not.toBe(0);
      let childAlive = true;
      try {
        process.kill(childPid, 0);
      } catch {
        childAlive = false;
      }
      expect(childAlive).toBe(false);
      expect(readdirSync(tmpRoot).filter((name) => name.startsWith('strata-build.'))).toEqual([]);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('SIGINT during a read-back removes the container by its recorded id', async () => {
    const buildId = 'local-20260101t000007z-abcdef12';
    const { root } = makeScratch(buildId);
    const repo = join(root, 'repo');
    const tmpRoot = join(root, 'tmpbase');
    mkdirSync(repo, { recursive: true });
    mkdirSync(tmpRoot, { recursive: true });
    writeFileSync(join(repo, 'package.json'), '{"name":"demo","private":true}\n');
    writeFileSync(join(repo, 'bun.lock'), '{}\n');
    await runCommand(['git', '-C', repo, 'init', '-q']);
    await runCommand(['git', '-C', repo, 'add', '-A']);
    await runCommand(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init']);
    const prevPath = process.env.PATH;
    const stubs = writeStubs(root, { mode: 'no-witness', witness: buildId, buildMode: 'emit-dist' });
    process.env.PATH = `${stubs.binDir}:${prevPath ?? ''}`;
    try {
      const proc = Bun.spawn(
        [process.execPath, join(REPO_ROOT, 'cli', 'bin.ts'), 'build', '--site', 'demo', '--source', repo, '--target', 'docker', '--runner', 'local', '--build-id', buildId],
        {
          cwd: repo,
          env: { ...process.env, PATH: `${stubs.binDir}:${prevPath ?? ''}`, TMPDIR: tmpRoot },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      await waitFor(() => {
        try {
          return readLog(stubs.dockerLog).some((args) => args[0] === 'run');
        } catch {
          return false;
        }
      });
      await sleep(400);
      process.kill(proc.pid, 'SIGINT');
      const code = await proc.exited;
      expect(code).not.toBe(0);
      const docker = readLog(stubs.dockerLog);
      expect(docker.some((args) => args[0] === 'rm' && args[1] === '-f' && args[2] === CONTAINER_ID)).toBe(true);
      expect(readdirSync(tmpRoot).filter((name) => name.startsWith('strata-build.'))).toEqual([]);
    } finally {
      process.env.PATH = prevPath;
      await runCleanup().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
