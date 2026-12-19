/**
 * The Docker target (design v0.8 §7.3 step 4, §11 B3): compose a private image
 * context from the verified artifact, build the image labelled with the build
 * id and a local-only tag, run it over a private data directory, read back the
 * witness and `/`, then stop and remove the container and prove the port
 * closed. No registry credential and no `latest` tag.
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
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { Server, createConnection } from 'node:net';
import { dirname, join, resolve, sep } from 'node:path';

import { runCommand, tmpBase } from './proc';

export const DOCKER_LABEL = 'io.nevrlabs.strata.build';
export const DOCKER_READBACK_MS = 60_000;

export interface DockerDeployInput {
  scratch: string;
  buildId: string;
  envFile?: string | undefined;
}

export interface DockerDeployResult {
  image: string;
  witness: string;
  status: 'staged locally';
}

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolveSleep) => {
    setTimeout(() => resolveSleep(), ms);
  });

const lastLine = (text: string): string => text.trim().split('\n').filter(Boolean).pop() ?? '';

function copyContextEntry(src: string, dest: string, root: string): void {
  const info = lstatSync(src);
  if (info.isSymbolicLink()) {
    const link = readlinkSync(src);
    const target = resolve(dirname(src), link);
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      throw new Error(`refusing a symlink that escapes the build tree: ${src}`);
    }
    symlinkSync(link, dest);
    return;
  }
  if (info.isDirectory()) {
    mkdirSync(dest, { mode: info.mode & 0o777 });
    chmodSync(dest, info.mode & 0o777);
    for (const name of readdirSync(src).sort()) copyContextEntry(join(src, name), join(dest, name), root);
    return;
  }
  if (info.isFile()) {
    copyFileSync(src, dest, constants.COPYFILE_EXCL);
    chmodSync(dest, info.mode & 0o777);
    return;
  }
  throw new Error(`refusing a non-regular file in the image context: ${src}`);
}

/** A4: only `dist/`, `node_modules/` and `package.json`, copied without following links. */
function composeContext(scratch: string, buildId: string): string {
  const context = mkdtempSync(join(tmpBase(), `strata-docker.${buildId}.`));
  try {
    const root = resolve(scratch);
    for (const name of ['dist', 'node_modules']) {
      copyContextEntry(join(root, name), join(context, name), root);
    }
    copyContextEntry(join(root, 'package.json'), join(context, 'package.json'), root);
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

export async function deployDocker(input: DockerDeployInput): Promise<DockerDeployResult> {
  const scratch = resolve(input.scratch);
  const dockerfile = join(scratch, 'node_modules', '@nevrlabs', 'strata', 'Dockerfile');
  const dfInfo = ((): Stats => {
    try {
      return lstatSync(dockerfile);
    } catch {
      throw new Error(`the installed package has no Dockerfile at ${dockerfile}`);
    }
  })();
  if (!dfInfo.isFile() || dfInfo.isSymbolicLink()) {
    throw new Error(`the installed package Dockerfile is not a regular file: ${dockerfile}`);
  }
  if (input.envFile !== undefined) {
    const envPath = resolve(input.envFile);
    try {
      lstatSync(envPath);
    } catch {
      throw new Error(`--env-file does not exist: ${envPath}`);
    }
  }

  const tag = `strata-${input.buildId}`;
  const context = composeContext(scratch, input.buildId);
  try {
    const built = await runCommand([
      'docker',
      'build',
      '--label',
      `${DOCKER_LABEL}=${input.buildId}`,
      '--tag',
      tag,
      '--file',
      dockerfile,
      context,
    ]);
    if (built.code !== 0) {
      throw new Error(`docker build failed (rc=${built.code}): ${lastLine(built.stderr) || lastLine(built.stdout)}`);
    }
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
  const inspected = await runCommand(['docker', 'image', 'inspect', '--format', '{{.Id}}', tag]);
  if (inspected.code !== 0 || !inspected.stdout.trim().startsWith('sha256:')) {
    throw new Error(`could not read the image digest for ${tag}: ${lastLine(inspected.stderr) || inspected.stdout.trim()}`);
  }
  const digest = inspected.stdout.trim();

  const dataDir = mkdtempSync(join(tmpBase(), 'strata-docker-data.'));
  chmodSync(dataDir, 0o700);
  const name = `strata-${input.buildId}-${randomBytes(4).toString('hex')}`;
  let container = false;
  try {
    const port = await freePort();
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const gid = typeof process.getgid === 'function' ? process.getgid() : 0;
    const runArgs = [
      'docker',
      'run',
      '-d',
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
    runArgs.push(tag);
    const started = await runCommand(runArgs);
    if (started.code !== 0) {
      throw new Error(`docker run failed (rc=${started.code}): ${lastLine(started.stderr) || lastLine(started.stdout)}`);
    }
    container = true;

    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + DOCKER_READBACK_MS;
    let last = 'no response';
    let witnessOk = false;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${base}/_strata/build-id`, {
          signal: AbortSignal.timeout(1500),
        });
        const body = await response.text();
        last = `status=${response.status} bytes=${body.length}`;
        if (response.status === 200 && body === input.buildId) {
          witnessOk = true;
          break;
        }
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      await sleep(150);
    }
    if (!witnessOk) {
      throw new Error(
        `read-back: /_strata/build-id did not return the witness ${input.buildId} within ${DOCKER_READBACK_MS / 1000}s (${last})`,
      );
    }

    const root = await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) });
    await root.arrayBuffer();
    if (root.status < 200 || root.status >= 400) {
      throw new Error(`read-back: GET / answered ${root.status}`);
    }

    const stopped = await runCommand(['docker', 'stop', name]);
    if (stopped.code !== 0) {
      throw new Error(`docker stop failed (rc=${stopped.code}): ${lastLine(stopped.stderr) || lastLine(stopped.stdout)}`);
    }
    const removed = await runCommand(['docker', 'rm', '-f', name]);
    if (removed.code !== 0) {
      throw new Error(`docker rm failed (rc=${removed.code}): ${lastLine(removed.stderr) || lastLine(removed.stdout)}`);
    }
    container = false;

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

    return { image: digest, witness: input.buildId, status: 'staged locally' };
  } catch (error) {
    if (container) {
      try {
        await runCommand(['docker', 'rm', '-f', name]);
      } catch {
        // Best-effort cleanup of a failed step's container.
      }
    }
    throw error;
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
