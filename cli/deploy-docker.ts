/**
 * The Docker target (design v0.8 §7.3 step 4, §11 B3): compose a private image
 * context from a clean install, the trusted CLI Dockerfile and the verified
 * artifact; build the image labelled with the build id and run it by the
 * immutable image id with `--pull=never`; read back the witness (redirects
 * refused) and `/`; stop and remove only the owned container; prove the port
 * closed. No registry credential, no `latest` tag, nothing named by tag at run.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { Server, createConnection } from 'node:net';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { addCleanup, runCleanup, runCommand, scrub, tmpBase } from './proc';

export const DOCKER_LABEL = 'io.nevrlabs.strata.build';
export const DOCKER_READBACK_MS = 60_000;

export interface DockerDeployInput {
  scratch: string;
  buildId: string;
  adapter: string;
  envFile?: string | undefined;
  log?: ((line: string) => void) | undefined;
}

export interface DockerDeployResult {
  image: { id: string; status: 'staged locally' };
  witness: string;
}

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolveSleep) => {
    setTimeout(() => resolveSleep(), ms);
  });

const lastLine = (text: string): string => text.trim().split('\n').filter(Boolean).pop() ?? '';

function copyContextEntry(src: string, dest: string): void {
  const info = lstatSync(src);
  if (info.isSymbolicLink()) {
    symlinkSync(readlinkSync(src), dest);
    return;
  }
  if (info.isDirectory()) {
    mkdirSync(dest, { mode: info.mode & 0o777 });
    chmodSync(dest, info.mode & 0o777);
    for (const name of readdirSync(src).sort()) copyContextEntry(join(src, name), join(dest, name));
    return;
  }
  if (info.isFile()) {
    copyFileSync(src, dest, constants.COPYFILE_EXCL);
    chmodSync(dest, info.mode & 0o777);
    return;
  }
  throw new Error(`refusing a non-regular file in the image context: ${src}`);
}

const CONTEXT_DB = /\.sqlite|\.db$/;
const CONTEXT_ENV = /^(?:\.env|\.dev\.vars)/;
const CONTEXT_CONFIG = /^\.npmrc$/;

/** Validate the final context: no database or config files under `dist/` or in the root `package.json`, every link stays inside it. */
export function validateContext(context: string): void {
  const base = realpathSync(context);
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const rel = relative(context, abs).split(sep).join('/');
      const info = lstatSync(abs);
      // N8: the name rules stop at the boundary — the site's own dist/ and
      // manifest. A dependency's `.env.example` or `*.db` fixture is its own.
      if (rel.startsWith('dist/') || rel === 'package.json') {
        if (CONTEXT_ENV.test(name)) throw new Error(`refusing an environment file in the image context: ${rel}`);
        if (CONTEXT_CONFIG.test(name)) throw new Error(`refusing a package config in the image context: ${rel}`);
        if (CONTEXT_DB.test(name)) throw new Error(`refusing a database file in the image context: ${rel}`);
      }
      if (info.isSymbolicLink()) {
        const target = resolve(dirname(abs), readlinkSync(abs));
        let real: string;
        try {
          real = realpathSync(target);
        } catch {
          throw new Error(`refusing a dangling link in the image context: ${rel}`);
        }
        if (real !== base && !real.startsWith(`${base}${sep}`)) {
          throw new Error(`refusing a link that leaves the image context: ${rel}`);
        }
        continue;
      }
      if (info.isDirectory()) visit(abs);
      else if (!info.isFile()) throw new Error(`refusing a non-regular file in the image context: ${rel}`);
    }
  };
  visit(context);
}

/**
 * F4: stage clean locked dependencies in `<scratch>/image/` apart from the
 * build's writes, then compose the context from that `node_modules`, the
 * verified `dist/` and the committed `package.json`, and validate it.
 */
export async function composeContext(scratch: string, buildId: string, adapter: string, log: (line: string) => void): Promise<string> {
  const root = resolve(scratch);
  const imageDir = join(root, 'image');
  mkdirSync(imageDir, { mode: 0o700 });
  chmodSync(imageDir, 0o700);
  for (const name of ['package.json', 'bun.lock']) {
    const from = join(root, name);
    const info = lstatSync(from);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error(`the committed ${name} is not a regular file`);
    copyFileSync(from, join(imageDir, name), constants.COPYFILE_EXCL);
  }
  // Local tarballs referenced by the committed manifest (`file:`) travel with
  // it so the frozen install resolves the same lock.
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  for (const group of [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies]) {
    for (const spec of Object.values(group ?? {})) {
      if (typeof spec !== 'string' || !spec.startsWith('file:')) continue;
      const rel = spec.slice('file:'.length);
      const abs = resolve(root, rel);
      if (abs === root || !abs.startsWith(`${root}${sep}`)) {
        throw new Error(`refusing a file: dependency outside the source tree: ${spec}`);
      }
      const info = lstatSync(abs);
      if (info.isSymbolicLink() || !info.isFile()) throw new Error(`the file: dependency is not a regular file: ${spec}`);
      const dest = join(imageDir, rel);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      copyFileSync(abs, dest, constants.COPYFILE_EXCL);
    }
  }
  const installed = await runCommand(['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--no-env-file'], {
    cwd: imageDir,
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: root,
      TMPDIR: join(root, 'tmp'),
      STRATA_ADAPTER: adapter,
    },
  });
  if (installed.code !== 0) {
    throw new Error(`image install failed (rc=${installed.code}): ${scrub(lastLine(installed.stderr) || lastLine(installed.stdout))}`);
  }
  log('image deps: ok (fresh frozen install apart from the build)');
  const nodeModules = join(imageDir, 'node_modules');
  const nmInfo = lstatSync(nodeModules);
  if (nmInfo.isSymbolicLink() || !nmInfo.isDirectory()) throw new Error('the clean install produced no node_modules directory');

  const context = mkdtempSync(join(tmpBase(), `strata-docker.${buildId}.`));
  try {
    copyContextEntry(join(root, 'dist'), join(context, 'dist'));
    copyContextEntry(nodeModules, join(context, 'node_modules'));
    copyContextEntry(join(imageDir, 'package.json'), join(context, 'package.json'));
    validateContext(context);
    return context;
  } catch (error) {
    rmSync(context, { recursive: true, force: true });
    throw error;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = new Server();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolvePort(port));
    });
  });
}

function portClosed(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (closed: boolean): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolvePort(closed);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once('connect', () => finish(false));
    socket.once('error', () => finish(true));
  });
}

/**
 * Drains the shared cleanup registry on every exit — the caller's scratch
 * cleanup with it (the build step registers it): nothing may use the scratch
 * after this call.
 */
export async function deployDocker(input: DockerDeployInput): Promise<DockerDeployResult> {
  const scratch = resolve(input.scratch);
  const log = input.log ?? ((line: string) => console.error(line));
  const dockerfile = fileURLToPath(new URL('../Dockerfile', import.meta.url));
  const dfInfo: Stats = lstatSync(dockerfile);
  if (dfInfo.isSymbolicLink() || !dfInfo.isFile()) {
    throw new Error(`the CLI package Dockerfile is not a regular file: ${dockerfile}`);
  }
  if (input.envFile !== undefined) {
    const envPath = resolve(input.envFile);
    try {
      lstatSync(envPath);
    } catch {
      throw new Error(`--env-file does not exist: ${envPath}`);
    }
  }

  let failed = false;
  let primary: unknown = null;
  let result: DockerDeployResult | null = null;
  try {
    const context = await composeContext(scratch, input.buildId, input.adapter, log);
    addCleanup(() => rmSync(context, { recursive: true, force: true }));

    const iidPath = join(scratch, 'image.id');
    const built = await runCommand([
      'docker',
      'build',
      '--iidfile',
      iidPath,
      '--label',
      `${DOCKER_LABEL}=${input.buildId}`,
      '-t',
      `strata:strata-${input.buildId}`,
      '--file',
      dockerfile,
      context,
    ]);
    if (built.code !== 0) {
      throw new Error(`docker build failed (rc=${built.code}): ${scrub(lastLine(built.stderr) || lastLine(built.stdout))}`);
    }
    const iidInfo = lstatSync(iidPath);
    if (iidInfo.isSymbolicLink() || !iidInfo.isFile()) throw new Error('docker build wrote no image id file');
    const imageId = readFileSync(iidPath, 'utf8').trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) {
      throw new Error(`docker build wrote an invalid image id: ${JSON.stringify(imageId)}`);
    }
    unlinkSync(iidPath);
    rmSync(context, { recursive: true, force: true });
    log(`image id: ${imageId}`);

    const dataDir = mkdtempSync(join(tmpBase(), 'strata-docker-data.'));
    chmodSync(dataDir, 0o700);
    addCleanup(() => rmSync(dataDir, { recursive: true, force: true }));

    const name = `strata-${input.buildId}-${randomBytes(4).toString('hex')}`;
    let containerRef = name;
    // Idempotent: the explicit removal below may already have removed it.
    addCleanup(async () => {
      const removed = await runCommand(['docker', 'rm', '-f', containerRef]);
      if (removed.code !== 0) {
        const detail = (removed.stderr || removed.stdout).trim();
        if (!/No such container/i.test(detail)) {
          throw new Error(`could not remove container ${containerRef} (rc=${removed.code}): ${scrub(detail)}`);
        }
      }
    });

    const port = await freePort();
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const gid = typeof process.getgid === 'function' ? process.getgid() : 0;
    const runArgs = [
      'docker',
      'run',
      '-d',
      '--pull=never',
      '--name',
      name,
      '--user',
      `${uid}:${gid}`,
      '-p',
      `127.0.0.1:${port}:4321`,
      '-v',
      `${dataDir}:/data`,
    ];
    if (input.envFile !== undefined) runArgs.push('--env-file', resolve(input.envFile));
    // Run by the immutable id from --iidfile, never by tag: a missing image
    // fails instead of being pulled from a registry.
    runArgs.push(imageId);
    log('run by image id: yes');
    log('pull policy: never');
    const started = await runCommand(runArgs);
    if (started.code !== 0) {
      throw new Error(`docker run failed (rc=${started.code}): ${scrub(lastLine(started.stderr) || lastLine(started.stdout))}`);
    }
    const containerId = started.stdout.trim();
    if (!/^[0-9a-f]{12,64}$/.test(containerId)) {
      throw new Error(`docker run returned no container id: ${JSON.stringify(containerId)}`);
    }
    containerRef = containerId;

    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + DOCKER_READBACK_MS;
    let last = 'no response';
    let witnessOk = false;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${base}/_strata/build-id`, {
          signal: AbortSignal.timeout(1500),
          redirect: 'manual',
        });
        if (response.status >= 300 && response.status < 400) {
          throw new Error(`read-back: /_strata/build-id answered ${response.status} (redirects are refused)`);
        }
        const body = await response.text();
        last = `status=${response.status} bytes=${body.length}`;
        if (response.status === 200 && body === input.buildId) {
          witnessOk = true;
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('redirects are refused')) throw error;
        last = message;
      }
      await sleep(150);
    }
    if (!witnessOk) {
      throw new Error(
        `read-back: /_strata/build-id did not return the witness ${input.buildId} within ${DOCKER_READBACK_MS / 1000}s (${last})`,
      );
    }

    const rootResponse = await fetch(`${base}/`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    await rootResponse.arrayBuffer();
    let pageStatus = rootResponse.status;
    if (pageStatus >= 300 && pageStatus < 400) {
      // The install's own `/` is a same-origin redirect (the plugin's 302 to its
      // home path); follow it by hand, never off this listener.
      const location = rootResponse.headers.get('location') ?? '';
      if (!location.startsWith('/') || location.startsWith('//')) {
        throw new Error(`read-back: GET / answered ${pageStatus} (redirects are refused: ${JSON.stringify(location)})`);
      }
      const followed = await fetch(`${base}${location}`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      await followed.arrayBuffer();
      pageStatus = followed.status;
    }
    if (pageStatus < 200 || pageStatus >= 300) {
      throw new Error(`read-back: GET / answered ${pageStatus}`);
    }

    const stopped = await runCommand(['docker', 'stop', containerRef]);
    if (stopped.code !== 0) {
      throw new Error(`docker stop failed (rc=${stopped.code}): ${lastLine(stopped.stderr) || lastLine(stopped.stdout)}`);
    }
    const removed = await runCommand(['docker', 'rm', '-f', containerRef]);
    if (removed.code !== 0) {
      throw new Error(`docker rm failed (rc=${removed.code}): ${scrub(lastLine(removed.stderr) || lastLine(removed.stdout))}`);
    }

    let closed = false;
    const closeDeadline = Date.now() + 10_000;
    while (Date.now() < closeDeadline) {
      if (await portClosed(port)) {
        closed = true;
        break;
      }
      await sleep(100);
    }
    if (!closed) throw new Error(`the published port ${port} is still open after the container stopped`);

    result = { image: { id: imageId, status: 'staged locally' }, witness: input.buildId };
  } catch (error) {
    failed = true;
    primary = error;
  }
  // One cleanup path for every exit: the context, the data directory and the
  // owned container are all registered with `addCleanup` (N1) and removed here
  // on success and failure alike; errors are surfaced, never swallowed.
  let cleanupError: unknown = null;
  try {
    await runCleanup();
  } catch (error) {
    cleanupError = error;
  }
  if (failed) {
    const message = primary instanceof Error ? primary.message : String(primary);
    if (cleanupError !== null) {
      const cleanupMessage = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      throw new Error(`${message}; cleanup failed: ${cleanupMessage}`);
    }
    throw primary instanceof Error ? primary : new Error(message);
  }
  if (cleanupError !== null) throw cleanupError;
  return result as DockerDeployResult;
}
