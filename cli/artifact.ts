/**
 * Artifact verification and receipt (design v0.8 §7.3 steps 3–4, K21).
 *
 * The build's own account (`<outDir>/../.strata-build/account.json`, written by
 * the adapter from `astro:build:ssr` and the SSR bundle) is the allowlist:
 * every file under `dist/` must be named there, and nothing is inferred from a
 * bundle's text. The common rules refuse symlinks, environment files, database
 * files, source maps, private fixtures, reserved `/_strata/*` public paths
 * before the witness, and anything outside `dist/`.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export type Mode = 'server' | 'static';

/** F1: the one build-id shape (lowercase, Docker-tag friendly). */
export const BUILD_ID_RE = /^[a-z0-9][a-z0-9.-]{0,110}$/;

export const ACCOUNT_FILE = join('.strata-build', 'account.json');

export interface Refusal {
  path: string;
  reason: string;
}

export interface Checksum {
  path: string;
  sha256: string;
}

export interface Receipt {
  build_id: string;
  site: string;
  commit: string;
  mode: Mode;
  target: string;
  package: { name: string; version: string };
  adapter: string;
  pins: { bun: string; astro: string };
  checksums: { files: number; sha256: string };
}

interface Entry {
  rel: string;
  abs: string;
  info: Stats;
}

const posix = (path: string): string => path.split(sep).join('/');

function isEnoent(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

/** A root must be a real directory: a linked `dist` is refused before any descendant is read. */
function assertRealDirectory(path: string, label: string): Stats {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (isEnoent(error)) throw new Error(`${label} does not exist: ${path}`);
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error(`${label} is a symlink: ${path}`);
  if (!info.isDirectory()) throw new Error(`${label} is not a directory: ${path}`);
  return info;
}

function walk(root: string): Entry[] {
  assertRealDirectory(root, 'artifact root');
  const entries: Entry[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const info = lstatSync(abs);
      const rel = posix(relative(root, abs));
      entries.push({ rel, abs, info });
      if (info.isDirectory()) visit(abs);
    }
  };
  visit(root);
  return entries;
}

const BAD_PATH = /[\\\u0000-\u001f\u007f]/;
const ENV_FILE = /^(?:\.env|\.dev\.vars)/;

function pathProblem(rel: string): string | null {
  if (rel === '' || BAD_PATH.test(rel) || rel.split('/').some((part) => part === '..' || part === '')) {
    return 'invalid path';
  }
  return null;
}

function commonProblem(rel: string, info: Stats): string | null {
  const invalid = pathProblem(rel);
  if (invalid) return invalid;
  if (info.isSymbolicLink()) return 'is a symlink';
  if (!info.isFile() && !info.isDirectory()) return 'is not a regular file or directory';
  const base = rel.split('/').pop() ?? rel;
  if (ENV_FILE.test(base)) return 'environment file is not allowed';
  if (base.includes('.sqlite') || base.endsWith('.db')) return 'database file is not allowed';
  if (base.endsWith('.map')) return 'source map is not allowed';
  if (/(?:^|\/)test\/fixtures(?:\/|$)/.test(rel)) return 'private fixture path is not allowed';
  return null;
}

/** Read the build's own account: the sorted allowlist outside `dist/`. Absent is a refusal. */
function readAccount(root: string, refusals: Refusal[]): Set<string> | null {
  const path = resolve(root, '..', ACCOUNT_FILE);
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (isEnoent(error)) {
      refusals.push({ path: ACCOUNT_FILE, reason: 'build account is missing' });
      return null;
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    refusals.push({ path: ACCOUNT_FILE, reason: 'build account is a symlink' });
    return null;
  }
  if (!info.isFile()) {
    refusals.push({ path: ACCOUNT_FILE, reason: 'build account is not a regular file' });
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    refusals.push({ path: ACCOUNT_FILE, reason: 'build account is not valid JSON' });
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    refusals.push({ path: ACCOUNT_FILE, reason: 'build account is not a list of paths' });
    return null;
  }
  const account = new Set<string>();
  for (const rel of parsed as string[]) {
    const invalid = pathProblem(rel);
    if (invalid !== null || rel.startsWith('/')) {
      refusals.push({ path: ACCOUNT_FILE, reason: `invalid account entry ${JSON.stringify(rel)}` });
      continue;
    }
    account.add(rel);
  }
  return account;
}

/**
 * Verify a built `dist` before it is staged (K21). Returns every refusal with
 * its path and reason; a file's content is never read into a message.
 */
export function verify(dist: string, mode: Mode): Refusal[] {
  // Static-only rules (no SSR artifacts belongs to ST1; the static verification
  // belongs to ST2). B3 implements the server branch and the rules common to
  // both. This is a named gap, not a branch that passes.
  if (mode !== 'server') {
    throw new Error(
      `verify: mode '${mode}' is not implemented in B3 (static verification belongs to ST2; the static generation belongs to ST1)`,
    );
  }
  const root = resolve(dist);
  const refusals: Refusal[] = [];
  const entries = walk(root);
  const account = readAccount(root, refusals);

  for (const entry of entries) {
    const problem = commonProblem(entry.rel, entry.info);
    if (problem) {
      refusals.push({ path: entry.rel, reason: problem });
      continue;
    }
    if (!entry.info.isFile()) continue;
    if (entry.rel.startsWith('client/')) {
      const publicPath = entry.rel.slice('client/'.length);
      if (publicPath === '_strata' || publicPath.startsWith('_strata/')) {
        refusals.push({ path: entry.rel, reason: 'reserved /_strata/* path before the witness' });
        continue;
      }
    }
    if (account !== null && !account.has(entry.rel)) {
      refusals.push({ path: entry.rel, reason: 'not accounted for by the build account' });
    }
  }

  const seen = new Set<string>();
  return refusals
    .filter((refusal) => {
      const key = `${refusal.path}\u0000${refusal.reason}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => left.path.localeCompare(right.path) || left.reason.localeCompare(right.reason));
}

/** SHA-256 per file, sorted paths, for the receipt. */
export function checksums(dist: string): Checksum[] {
  const root = resolve(dist);
  const files: Checksum[] = [];
  for (const entry of walk(root)) {
    if (!entry.info.isFile()) {
      if (entry.info.isSymbolicLink()) throw new Error(`checksums: refusing symlink ${entry.rel}`);
      continue;
    }
    files.push({
      path: entry.rel,
      sha256: createHash('sha256').update(readFileSync(entry.abs)).digest('hex'),
    });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

/** One digest over the sorted `path sha256` lines. */
export function checksumsDigest(files: readonly Checksum[]): string {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\n`);
  return hash.digest('hex');
}

/** Ensure `path` (an existing directory chain under `base`) is real and inside `base`. */
function assertInside(path: string, base: string): void {
  const real = realpathSync(path);
  const baseReal = realpathSync(base);
  if (real !== baseReal && !real.startsWith(`${baseReal}${sep}`)) {
    throw new Error(`refusing a path outside the scratch: ${path}`);
  }
}

/**
 * Write the build's version witness: the one `/_strata/*` artifact file. The
 * write is exclusive and never follows a link; its directory must be real and
 * inside the scratch.
 */
export function witness(dist: string, buildId: string, scratch: string): string {
  if (!BUILD_ID_RE.test(buildId)) throw new Error(`witness: unsafe build id ${JSON.stringify(buildId)}`);
  const root = resolve(dist);
  assertRealDirectory(root, 'artifact root');
  assertRealDirectory(scratch, 'scratch');
  const client = join(root, 'client');
  assertRealDirectory(client, 'client directory');
  const dir = join(client, '_strata');
  try {
    const info = lstatSync(dir);
    if (info.isSymbolicLink()) throw new Error(`witness directory is a symlink: ${dir}`);
    if (!info.isDirectory()) throw new Error(`witness directory is not a directory: ${dir}`);
  } catch (error) {
    if (!isEnoent(error)) throw error;
    mkdirSync(dir, { mode: 0o755 });
  }
  assertInside(dir, scratch);
  const path = join(dir, 'build-id');
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o644);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'EEXIST') {
      throw new Error(`witness already exists: ${path}`);
    }
    throw error;
  }
  try {
    writeSync(fd, buildId);
    chmodSync(path, 0o644);
  } finally {
    closeSync(fd);
  }
  return path;
}

export interface ReceiptInput {
  dist: string;
  scratch: string;
  buildId: string;
  site: string;
  commit: string;
  mode: Mode;
  target: string;
  adapter: string;
}

/** The site's installed package (not the invoking CLI), as the receipt's provenance. */
function packageInfo(scratch: string): { name: string; version: string } {
  const path = join(scratch, 'node_modules', '@nevrlabs', 'strata', 'package.json');
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error(`receipt: the site has no installed @nevrlabs/strata package at ${path}`);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`receipt: ${path} is not a regular file`);
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown; version?: unknown };
  if (typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
    throw new Error(`receipt: ${path} has no name or version`);
  }
  return { name: parsed.name, version: parsed.version };
}

function astroVersion(scratch: string): string {
  const path = join(scratch, 'node_modules', 'astro', 'package.json');
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
  if (typeof parsed.version !== 'string') throw new Error(`receipt: ${path} has no version`);
  return parsed.version;
}

/**
 * Write `<scratch>/receipt.json` outside the public tree (K21): pins, mode,
 * target, adapter and checksums. It contains no environment value.
 */
export function receipt(input: ReceiptInput): Receipt {
  if (typeof input.adapter !== 'string' || input.adapter.trim() === '') {
    throw new Error('receipt: STRATA_ADAPTER was not set for the build; refusing to guess an adapter');
  }
  assertRealDirectory(input.scratch, 'scratch');
  const files = checksums(input.dist);
  const result: Receipt = {
    build_id: input.buildId,
    site: input.site,
    commit: input.commit,
    mode: input.mode,
    target: input.target,
    package: packageInfo(input.scratch),
    adapter: input.adapter,
    pins: { bun: Bun.version, astro: astroVersion(input.scratch) },
    checksums: { files: files.length, sha256: checksumsDigest(files) },
  };
  const path = join(input.scratch, 'receipt.json');
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'EEXIST') {
      throw new Error(`receipt already exists: ${path}`);
    }
    throw error;
  }
  try {
    writeSync(fd, `${JSON.stringify(result, null, 2)}\n`);
    chmodSync(path, 0o600);
  } finally {
    closeSync(fd);
  }
  return result;
}
