/**
 * The Bun runtime bindings behind the `cloudflare:workers` shim (design v0.8
 * §2.1, §11 B2; #66). One install per process: `initBunEnv()` validates the
 * private site tree, opens `<STRATA_DATA_DIR>/db.sqlite`, applies the
 * migrations once before the listener starts, and assembles the `env` object
 * the store modules read. Strings come from the process environment under the
 * same names the Worker uses.
 *
 * #66: the runtime binding exposes only `prepare` and `batch`; the owner handle
 * (`raw`, `close`) stays module-private here, and storage opens only under a
 * private, service-owned, non-symlink tree. The ancestors of that tree must be
 * service-controlled too: these checks are by path, so a parent another account
 * can rename could swap the tree after them (provisioning owns the location).
 */
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openBunDb, type BunD1Database, type BunDb } from './bun-db';
import { createFileStore, type BunFileStore } from './bun-files';
import { migrate } from './bun-migrate';

/**
 * The package's migrations: the installed package first (N6: the site's
 * `node_modules/@nevrlabs/strata/migrations`, both spellings), then the
 * package-relative `../../migrations` (source package root, or the bundled
 * entry's site), and the site's own cwd `migrations/` only on absence. A
 * lookup error other than ENOENT is rethrown; a directory that exists but is
 * not a real directory is refused.
 */
export function defaultMigrations(): string {
  return resolveMigrations([
    join(process.cwd(), 'node_modules', '@nevrlabs', 'strata', 'migrations'),
    fileURLToPath(new URL('../../node_modules/@nevrlabs/strata/migrations', import.meta.url)),
    fileURLToPath(new URL('../../migrations', import.meta.url)),
    join(process.cwd(), 'migrations'),
  ]);
}

/** R1 (design v0.8 §4.1, §11): the registry's migrations, resolved the same way. */
export function defaultRegistryMigrations(): string {
  return resolveMigrations([
    join(process.cwd(), 'node_modules', '@nevrlabs', 'strata', 'migrations', 'registry'),
    fileURLToPath(new URL('../../node_modules/@nevrlabs/strata/migrations/registry', import.meta.url)),
    fileURLToPath(new URL('../../migrations/registry', import.meta.url)),
    join(process.cwd(), 'migrations', 'registry'),
  ]);
}

function resolveMigrations(candidates: readonly string[]): string {
  for (const candidate of candidates) {
    let info: Stats;
    try {
      info = lstatSync(candidate);
    } catch (error) {
      if (ENOENT(error)) continue;
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw new Error(`bun-env: refusing migrations directory ${candidate}: is a symlink`);
    }
    if (!info.isDirectory()) {
      throw new Error(`bun-env: refusing migrations path ${candidate}: is not a directory`);
    }
    return candidate;
  }
  throw new Error(`bun-env: no migrations directory found (looked in ${candidates.join(', ')})`);
}

export interface BunEnv {
  DB: BunD1Database;
  FILES: BunFileStore;
  /** R1: the control plane's registry binding, assembled by R2; never for a site. */
  REGISTRY?: BunD1Database;
  /** R1 (L4): the registry's sealing key, 32 bytes base64. */
  STRATA_REGISTRY_KEY?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_PROJECT_ID?: string;
  OIDC_AGENT_CLIENT_IDS?: string;
  OIDC_AGENT_AUDIENCE?: string;
  SESSION_SECRET?: string;
  OPERATOR_TOKEN?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
}

const read = (name: string): string | undefined => process.env[name];
const runningUid = (): number => (process.getuid ? process.getuid() : -1);

/** §8: `STRATA_GH_*` → `GH_*` → `GITHUB_*`, first non-empty name wins. */
function readSecret(name: 'APP_ID' | 'APP_PRIVATE_KEY' | 'INSTALLATION_ID'): string | undefined {
  for (const candidate of [`STRATA_GH_${name}`, `GH_${name}`, `GITHUB_${name}`]) {
    const value = read(candidate);
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

let current: BunEnv | null = null;
let currentDb: BunDb | null = null;

const ENOENT = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

function inspect(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (ENOENT(error)) return null;
    throw error;
  }
}

const modeOf = (info: Stats): string => `0${(info.mode & 0o777).toString(8).padStart(3, '0')}`;

/** #66: a directory must exist, not be a symlink, be ours with no group/other bits. */
function validateDirectory(path: string, label: string): void {
  const info = inspect(path);
  if (!info) throw new Error(`bun-env: refusing ${label} ${path}: does not exist`);
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing ${label} ${path}: is a symlink`);
  if (!info.isDirectory()) throw new Error(`bun-env: refusing ${label} ${path}: is not a directory`);
  if (info.uid !== runningUid()) {
    throw new Error(`bun-env: refusing ${label} ${path}: is owned by uid ${info.uid}, not ${runningUid()}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`bun-env: refusing ${label} ${path}: has group/other permissions (${modeOf(info)})`);
  }
}

/** #66: an existing database file must be a regular, non-symlink, private file of ours. */
function validateDatabaseFile(path: string, info: Stats): void {
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing database file ${path}: is a symlink`);
  if (!info.isFile()) throw new Error(`bun-env: refusing database file ${path}: is not a regular file`);
  if (info.uid !== runningUid()) {
    throw new Error(`bun-env: refusing database file ${path}: is owned by uid ${info.uid}, not ${runningUid()}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`bun-env: refusing database file ${path}: has group/other permissions (${modeOf(info)})`);
  }
}

export function initBunEnv(dataDir: string, migrationsDir = defaultMigrations()): BunEnv {
  if (!dataDir) throw new Error('STRATA_DATA_DIR is required (the directory holding db.sqlite and files/)');
  // One spelling of the root for every check and every path built from it: a
  // trailing separator would make `lstat` report a link's target instead of the link.
  const root = resolve(dataDir);
  validateDirectory(root, 'data directory');
  const filesDir = join(root, 'files');
  const dbPath = join(root, 'db.sqlite');

  // Validate everything present before creating or opening anything, so an
  // unsafe member refuses the whole initialisation with nothing left behind.
  const existingFiles = inspect(filesDir);
  if (existingFiles) validateDirectory(filesDir, 'files directory');
  const existingDb = inspect(dbPath);
  if (existingDb) validateDatabaseFile(dbPath, existingDb);

  if (!existingFiles) {
    mkdirSync(filesDir, { mode: 0o700 });
    validateDirectory(filesDir, 'files directory');
  }
  if (!existingDb) {
    const fd = openSync(dbPath, 'wx', 0o600);
    closeSync(fd);
    validateDatabaseFile(dbPath, lstatSync(dbPath));
  }

  // A repeated initialisation releases the previous environment; a failed one releases its own.
  if (current) closeBunEnv();
  const db = openBunDb(dbPath);
  try {
    migrate(db.raw, migrationsDir);
  } catch (error) {
    db.close();
    throw error;
  }
  currentDb = db;
  const { prepare, batch } = db;
  current = {
    DB: { prepare, batch },
    FILES: createFileStore(filesDir),
    OIDC_ISSUER: read('OIDC_ISSUER'),
    OIDC_CLIENT_ID: read('OIDC_CLIENT_ID'),
    OIDC_CLIENT_SECRET: read('OIDC_CLIENT_SECRET'),
    OIDC_PROJECT_ID: read('OIDC_PROJECT_ID'),
    OIDC_AGENT_CLIENT_IDS: read('OIDC_AGENT_CLIENT_IDS'),
    OIDC_AGENT_AUDIENCE: read('OIDC_AGENT_AUDIENCE'),
    SESSION_SECRET: read('SESSION_SECRET'),
    OPERATOR_TOKEN: read('OPERATOR_TOKEN'),
    STRATA_REGISTRY_KEY: read('STRATA_REGISTRY_KEY'),
    GITHUB_APP_ID: readSecret('APP_ID'),
    GITHUB_APP_PRIVATE_KEY: readSecret('APP_PRIVATE_KEY'),
    GITHUB_INSTALLATION_ID: readSecret('INSTALLATION_ID'),
  };
  return current;
}

export function closeBunEnv(): void {
  currentDb?.close();
  currentDb = null;
  current = null;
}

/**
 * R1 (design v0.8 §4.1, L14, §11): opens `<dataDir>/registry.db` under the
 * same three private-tree checks the site database gets (#66), applies
 * `migrations/registry/*.sql` through `migrate()`, and returns only
 * `{ prepare, batch }` — never the owner handle.
 */
export function openBunRegistry(
  dataDir: string,
  migrationsDir = defaultRegistryMigrations(),
): BunD1Database {
  if (!dataDir) throw new Error('the registry data directory is required');
  const root = resolve(dataDir);
  validateDirectory(root, 'data directory');
  const dbPath = join(root, 'registry.db');
  const existing = inspect(dbPath);
  if (existing) validateDatabaseFile(dbPath, existing);
  else {
    const fd = openSync(dbPath, 'wx', 0o600);
    closeSync(fd);
    validateDatabaseFile(dbPath, lstatSync(dbPath));
  }
  const db = openBunDb(dbPath);
  try {
    migrate(db.raw, migrationsDir);
  } catch (error) {
    db.close();
    throw error;
  }
  const { prepare, batch } = db;
  return { prepare, batch };
}

/**
 * The `cloudflare:workers` `env`: resolved per access, so the server bundle
 * may import it before `initBunEnv()` runs (the entry initialises before it
 * listens).
 */
export const env: BunEnv = new Proxy({} as BunEnv, {
  get(_target, property) {
    if (typeof property !== 'string') return undefined;
    if (!current) throw new Error('bun-env: bindings read before initBunEnv()');
    return (current as unknown as Record<string, unknown>)[property];
  },
  has(_target, property) {
    return current !== null && typeof property === 'string' && property in current;
  },
});
