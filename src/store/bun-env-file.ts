/**
 * R3 — the site's env file: the one validated source of a provisioned site's
 * runtime settings (design v0.8 §3.2; H2, H10). Extracted from `bun-env.ts` so
 * the boot contract is testable without the `bun:sqlite` import.
 *
 * Boot contract (H2):
 *  - the data tree is checked first (private, non-symlink, ours; bun-paths), so
 *    a bad tree refuses before the env file is read;
 *  - the file is read once and validated whole before anything loads: 0600,
 *    regular file, ours, valid `KEY=value` lines, `STRATA_SITE_ID` equal to the
 *    tree's basename, and `OPERATOR_TOKEN`, `SESSION_SECRET` and
 *    `STRATA_EXPECTED_HOST` present;
 *  - a process setting that disagrees with the file is refused: systemd passes
 *    the same file through its EnvironmentFile parser, so a differing value is
 *    a conflicting source (H10 keeps the two parses identical by refusing the
 *    values systemd would alter);
 *  - absence of the file is the legacy process-only start (the Bun harness and
 *    the Docker image's own env): documented, no file, hostname check optional;
 *  - a provisioned site (file present) without `STRATA_EXPECTED_HOST` refuses
 *    to boot: a site reachable under any Host would answer for every name.
 */
import { lstatSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { ensurePrivateDirectory } from './bun-paths';

const ENOENT = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

function inspect(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (ENOENT(error)) return null;
    throw error;
  }
}

/** The one env-file line parser: `KEY=value`, `#` comments and blank lines. */
export function parseEnvText(text: string, path: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line === '' || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) throw new Error(`bun-env: refusing env file ${path}: malformed line ${index + 1}`);
    const key = line.slice(0, equals);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw new Error(`bun-env: refusing env file ${path}: bad key on line ${index + 1}`);
    }
    if (values.has(key)) throw new Error(`bun-env: refusing env file ${path}: duplicate key ${key}`);
    values.set(key, line.slice(equals + 1));
  }
  return values;
}

export function loadBunEnvFile(
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const root = resolve(dataDir);
  // H2: the tree is checked before the env file is read.
  ensurePrivateDirectory(root, 'data directory');
  const envPath = join(root, 'env');
  const info = inspect(envPath);
  if (!info) return false;
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing env file ${envPath}: is a symlink`);
  if (!info.isFile()) throw new Error(`bun-env: refusing env file ${envPath}: is not a regular file`);
  const uid = process.getuid ? process.getuid() : -1;
  if (info.uid !== uid) {
    throw new Error(`bun-env: refusing env file ${envPath}: is owned by uid ${info.uid}, not ${uid}`);
  }
  if ((info.mode & 0o777) !== 0o600) {
    throw new Error(`bun-env: refusing env file ${envPath}: must be mode 0600`);
  }
  const values = parseEnvText(readFileSync(envPath, 'utf8'), envPath);
  const siteId = values.get('STRATA_SITE_ID');
  if (!siteId) throw new Error(`bun-env: refusing env file ${envPath}: missing STRATA_SITE_ID`);
  const expected = basename(root);
  if (siteId !== expected) {
    throw new Error(`bun-env: refusing env file ${envPath}: belongs to site ${siteId}, not ${expected}`);
  }
  for (const key of ['OPERATOR_TOKEN', 'SESSION_SECRET', 'STRATA_EXPECTED_HOST']) {
    if (!values.get(key)) throw new Error(`bun-env: refusing env file ${envPath}: missing ${key}`);
  }
  // H2: a process setting that disagrees with the file is a second source.
  const conflicts: string[] = [];
  for (const [key, value] of values) {
    if (key === 'STRATA_SITE_ID') continue;
    const inherited = env[key];
    if (inherited !== undefined && inherited !== value) conflicts.push(key);
  }
  if (conflicts.length > 0) {
    throw new Error(
      `bun-env: refusing env file ${envPath}: process environment conflicts with ${conflicts.join(', ')}`,
    );
  }
  for (const [key, value] of values) {
    if (key !== 'STRATA_SITE_ID' && env[key] === undefined) env[key] = value;
  }
  return true;
}
