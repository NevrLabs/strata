/**
 * `strata build` (design v0.8 §7.3 steps 1–4, §11 B3): the runner's steps in
 * order — a row with a commit, a private scratch, the source at that commit,
 * frozen install and Astro under Bun with a whitelisted environment, then
 * verification, the witness, the receipt and the target.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { receipt, verify, witness, type Mode, type Receipt } from './artifact';
import { deployDocker, type DockerDeployResult } from './deploy-docker';
import { runCommand, tmpBase } from './proc';
import { archiveSource, checkSource } from './source';

export type Logger = (line: string) => void;

export interface BuildRow {
  site: string;
  source: string;
  source_commit?: string | null | undefined;
  target: string;
  runner: string;
  mode?: Mode | undefined;
  build_id?: string | undefined;
  env_file?: string | undefined;
}

export interface PreparedRow {
  site: string;
  source: string;
  source_commit: string;
  target: 'docker';
  runner: 'local';
  mode: 'server';
  build_id: string;
  env_file?: string | undefined;
}

export const STEP_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'STRATA_ADAPTER'] as const;

const defaultLog: Logger = (line) => console.error(line);

export function defaultBuildId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `local-${stamp}-${randomBytes(4).toString('hex')}`;
}

/** K17: a row without a commit is refused before any step, directory or child runs. */
export function prepareRow(row: BuildRow): PreparedRow {
  if (typeof row.source_commit !== 'string' || row.source_commit.trim() === '') {
    throw new Error('K17: build row has no source_commit; refusing before any step runs');
  }
  if (row.site.trim() === '') throw new Error('build row has no site');
  if (row.source.trim() === '') throw new Error('build row has no source checkout');
  if (row.target === 's3') throw new Error('--target s3 is not implemented in B3; the s3 target arrives in ST3');
  if (row.target === 'cloudflare') {
    throw new Error('--target cloudflare is not implemented in B3; the Cloudflare target arrives in R4');
  }
  if (row.target !== 'docker') throw new Error(`unknown target '${row.target}' (B3 supports --target docker)`);
  if (row.runner === 'hosted') throw new Error('--runner hosted is not implemented in B3; the hosted runner arrives in P6');
  if (row.runner !== 'local') throw new Error(`unknown runner '${row.runner}' (B3 supports --runner local)`);
  const mode = row.mode ?? 'server';
  if (mode !== 'server') {
    throw new Error(`mode '${mode}' is not implemented in B3; static mode arrives in ST1/ST3`);
  }
  const buildId = row.build_id ?? defaultBuildId();
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(buildId)) {
    throw new Error(`unsafe --build-id ${JSON.stringify(buildId)} (use letters, digits, dot, underscore, dash)`);
  }
  return {
    site: row.site,
    source: row.source,
    source_commit: row.source_commit.trim(),
    target: 'docker',
    runner: 'local',
    mode: 'server',
    build_id: buildId,
    env_file: row.env_file,
  };
}

/** A4: one private scratch `${TMPDIR:-/tmp}/strata-build.<build-id>.<8 hex>/`, mode 0700. */
export function createScratch(buildId: string): string {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(buildId)) throw new Error(`scratch: unsafe build id ${JSON.stringify(buildId)}`);
  const base = tmpBase();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const path = join(base, `strata-build.${buildId}.${randomBytes(4).toString('hex')}`);
    try {
      mkdirSync(path, { mode: 0o700 });
      chmodSync(path, 0o700);
      const tmp = join(path, 'tmp');
      mkdirSync(tmp, { mode: 0o700 });
      chmodSync(tmp, 0o700);
      return path;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error(`could not create a private scratch under ${base}`);
}

/** Steps 2: PATH, HOME and TMPDIR pointed into the scratch, and the runner's STRATA_ADAPTER. */
export function buildEnvironment(scratch: string, adapter: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: scratch,
    TMPDIR: join(scratch, 'tmp'),
    STRATA_ADAPTER: adapter,
  };
}

export function adapterFor(row: PreparedRow): string {
  // The runner sets STRATA_ADAPTER from the mode and target, never the site's code.
  if (row.mode === 'server' && row.target === 'docker') return 'bun';
  throw new Error(`no adapter for mode ${row.mode} and target ${row.target}`);
}

const lastLine = (text: string): string => text.trim().split('\n').filter(Boolean).pop() ?? '';

export async function installStep(scratch: string, adapter: string, log: Logger = defaultLog): Promise<void> {
  const result = await runCommand(['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--no-env-file'], {
    cwd: scratch,
    env: buildEnvironment(scratch, adapter),
  });
  if (result.code !== 0) {
    throw new Error(`install failed (rc=${result.code}): ${lastLine(result.stderr) || lastLine(result.stdout)}`);
  }
  log('install: ok (rc=0, frozen lockfile, no lifecycle scripts)');
}

export async function buildStep(scratch: string, adapter: string, log: Logger = defaultLog): Promise<void> {
  const buildResult = await runCommand(
    ['bun', 'run', '--no-env-file', './node_modules/astro/bin/astro.mjs', 'build'],
    {
      cwd: scratch,
      env: buildEnvironment(scratch, adapter),
    },
  );
  if (buildResult.code !== 0) {
    throw new Error(`build failed (rc=${buildResult.code}): ${lastLine(buildResult.stderr) || lastLine(buildResult.stdout)}`);
  }
  log(`build: ok (rc=0, STRATA_ADAPTER=${adapter})`);
}

export interface BuildResult {
  receipt: Receipt;
  deploy?: DockerDeployResult;
}

let activeScratch: string | null = null;

/** The bin's signal handler calls this so an interrupt removes the scratch too. */
export function cleanupActiveScratch(): void {
  if (activeScratch === null) return;
  try {
    rmSync(activeScratch, { recursive: true, force: true });
  } catch {
    // Best-effort on process interruption.
  }
  activeScratch = null;
}

export async function runBuild(row: BuildRow, options: { log?: Logger } = {}): Promise<BuildResult> {
  const log = options.log ?? defaultLog;
  let scratch = '';
  try {
    const prepared = prepareRow(row);
    log(`prepareRow: ok (site=${prepared.site}, commit=${prepared.source_commit}, target=${prepared.target})`);
    scratch = createScratch(prepared.build_id);
    activeScratch = scratch;
    log(`scratch: ok (${scratch})`);

    const checked = await checkSource(prepared.source, prepared.source_commit);
    await archiveSource(checked, scratch);
    log(`source: ok (${checked.commit} at ${checked.source})`);

    const adapter = adapterFor(prepared);
    await installStep(scratch, adapter, log);
    await buildStep(scratch, adapter, log);

    const dist = join(scratch, 'dist');
    const refusals = verify(dist, prepared.mode);
    if (refusals.length > 0) {
      const detail = refusals
        .slice(0, 6)
        .map((refusal) => `${refusal.path} (${refusal.reason})`)
        .join('; ');
      throw new Error(`verify refused ${refusals.length} path(s): ${detail}`);
    }
    log('verify: ok (server artifact verified against the build manifest)');

    witness(dist, prepared.build_id);
    log(`witness: ok (/_strata/build-id = ${prepared.build_id})`);

    const result = receipt({
      dist,
      scratch,
      buildId: prepared.build_id,
      site: prepared.site,
      commit: checked.commit,
      mode: prepared.mode,
      target: prepared.target,
    });
    log(`receipt: ok (${join(scratch, 'receipt.json')})`);

    let deploy: DockerDeployResult | undefined;
    if (prepared.target === 'docker') {
      deploy = await deployDocker({
        scratch,
        buildId: prepared.build_id,
        envFile: prepared.env_file,
      });
      log(`witness read back: ${deploy.witness}`);
      log(`image: ${deploy.image}`);
      log(`port closed after stop: yes`);
      log(`deploy-docker: ok (image=${deploy.image}, witness=${deploy.witness}, status=${deploy.status})`);
    }
    return deploy ? { receipt: result, deploy } : { receipt: result };
  } finally {
    if (scratch !== '') {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } finally {
        if (activeScratch === scratch) activeScratch = null;
      }
    }
  }
}
