/**
 * R3 — the site's env file: the one validated source of a provisioned site's
 * runtime settings (design v0.8 §3.2; K16). Extracted from `bun-env.ts` so the
 * contract is testable without the `bun:sqlite` import.
 *
 * The site's runtime secrets live in `<data>/env`, 0600, and name the site
 * they belong to. Refuses a symlink, another owner, a shared mode, a malformed
 * file or an env file copied from another site's tree.
 */
import { lstatSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const ENOENT = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

function inspect(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (ENOENT(error)) return null;
    throw error;
  }
}

export function loadBunEnvFile(
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const root = resolve(dataDir);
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
  const values = new Map<string, string>();
  for (const [index, line] of readFileSync(envPath, 'utf8').split(/\r?\n/).entries()) {
    if (line === '' || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) throw new Error(`bun-env: refusing env file ${envPath}: malformed line ${index + 1}`);
    const key = line.slice(0, equals);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw new Error(`bun-env: refusing env file ${envPath}: bad key on line ${index + 1}`);
    }
    if (values.has(key)) throw new Error(`bun-env: refusing env file ${envPath}: duplicate key ${key}`);
    values.set(key, line.slice(equals + 1));
  }
  const siteId = values.get('STRATA_SITE_ID');
  if (!siteId) throw new Error(`bun-env: refusing env file ${envPath}: missing STRATA_SITE_ID`);
  const expected = basename(root);
  if (siteId !== expected) {
    throw new Error(`bun-env: refusing env file ${envPath}: belongs to site ${siteId}, not ${expected}`);
  }
  for (const key of ['OPERATOR_TOKEN', 'SESSION_SECRET']) {
    if (!values.get(key)) throw new Error(`bun-env: refusing env file ${envPath}: missing ${key}`);
  }
  for (const [key, value] of values) {
    if (key !== 'STRATA_SITE_ID' && env[key] === undefined) env[key] = value;
  }
  return true;
}
