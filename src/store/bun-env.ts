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
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensurePrivateDatabaseFile,
  ensurePrivateDirectory,
  closeBunDb,
  migrateBunDb,
  openBunDb,
  type BunD1Database,
} from './bun-db';
import { createFileStore, type BunFileStore } from './bun-files';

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
  /** R2 (D3): `kid:key,kid:key` — read only by `src/auth/cli-bearer.ts`. */
  STRATA_BEARER_KEYS?: string;
  /** R2 (D6): the seeded operator subs, comma-separated. */
  STRATA_OPERATORS?: string;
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

/** §8: `STRATA_GH_*` → `GH_*` → `GITHUB_*`, first non-empty name wins. */
function readSecret(name: 'APP_ID' | 'APP_PRIVATE_KEY' | 'INSTALLATION_ID'): string | undefined {
  for (const candidate of [`STRATA_GH_${name}`, `GH_${name}`, `GITHUB_${name}`]) {
    const value = read(candidate);
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

/**
 * R2 (D2): the control plane's Bun bindings — `DB` and `REGISTRY` are the one
 * registry database, opened by the control entry through `openBunRegistry`.
 * The control plane holds no site database and no files store.
 */
export interface ControlBunEnv {
  DB: BunD1Database;
  REGISTRY: BunD1Database;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_PROJECT_ID?: string;
  OIDC_AGENT_CLIENT_IDS?: string;
  OIDC_AGENT_AUDIENCE?: string;
  SESSION_SECRET?: string;
  STRATA_REGISTRY_KEY?: string;
  STRATA_BEARER_KEYS?: string;
  STRATA_OPERATORS?: string;
  STRATA_PUBLIC_ORIGIN?: string;
}

let current: BunEnv | ControlBunEnv | null = null;
let currentDb: BunD1Database | null = null;

const ENOENT = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

function inspect(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (ENOENT(error)) return null;
    throw error;
  }
}

/**
 * R3: the site's runtime secrets live in `<data>/env`, 0600, and name the
 * site they belong to. Refuses a symlink, another owner, a shared mode, a
 * malformed file or an env file copied from another site's tree; values are
 * loaded only where the process has not already set them. Absence is the
 * pre-provisioning harness case (process env only).
 */
export function loadBunEnvFile(dataDir: string): boolean {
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
    if (key !== 'STRATA_SITE_ID' && process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

export function initBunEnv(dataDir: string, migrationsDir = defaultMigrations()): BunEnv {
  if (!dataDir) throw new Error('STRATA_DATA_DIR is required (the directory holding db.sqlite and files/)');
  // One spelling of the root for every check and every path built from it: a
  // trailing separator would make `lstat` report a link's target instead of the link.
  const root = resolve(dataDir);
  ensurePrivateDirectory(root, 'data directory');
  const filesDir = join(root, 'files');
  const dbPath = join(root, 'db.sqlite');

  // Validate everything present before creating or opening anything, so an
  // unsafe member refuses the whole initialisation with nothing left behind.
  const existingFiles = inspect(filesDir);
  if (existingFiles) ensurePrivateDirectory(filesDir, 'files directory');
  const existingDb = inspect(dbPath);
  if (existingDb) ensurePrivateDatabaseFile(dbPath, 'database file');

  if (!existingFiles) {
    mkdirSync(filesDir, { mode: 0o700 });
    ensurePrivateDirectory(filesDir, 'files directory');
  }
  if (!existingDb) ensurePrivateDatabaseFile(dbPath, 'database file');

  // A repeated initialisation releases the previous environment; a failed one releases its own.
  if (current) closeBunEnv();
  const db = openBunDb(dbPath);
  try {
    migrateBunDb(db, migrationsDir);
  } catch (error) {
    closeBunDb(db);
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
    GITHUB_APP_ID: readSecret('APP_ID'),
    GITHUB_APP_PRIVATE_KEY: readSecret('APP_PRIVATE_KEY'),
    GITHUB_INSTALLATION_ID: readSecret('INSTALLATION_ID'),
  };
  return current;
}

export function closeBunEnv(): void {
  if (currentDb) closeBunDb(currentDb);
  currentDb = null;
  current = null;
}

/**
 * R2 (D2): the control plane's Bun bindings. The caller opens `registry.db`
 * through `openBunRegistry` (R1's opener, the control entry its only
 * production caller) and hands the facade here so `src/store/registry/` reads
 * the same database as `REGISTRY` and as `DB` (src/auth/sessions.ts).
 */
export function initBunControlEnv(registry: BunD1Database): ControlBunEnv {
  if (current) closeBunEnv();
  current = {
    DB: registry,
    REGISTRY: registry,
    OIDC_ISSUER: read('OIDC_ISSUER'),
    OIDC_CLIENT_ID: read('OIDC_CLIENT_ID'),
    OIDC_CLIENT_SECRET: read('OIDC_CLIENT_SECRET'),
    OIDC_PROJECT_ID: read('OIDC_PROJECT_ID'),
    OIDC_AGENT_CLIENT_IDS: read('OIDC_AGENT_CLIENT_IDS'),
    OIDC_AGENT_AUDIENCE: read('OIDC_AGENT_AUDIENCE'),
    SESSION_SECRET: read('SESSION_SECRET'),
    STRATA_REGISTRY_KEY: read('STRATA_REGISTRY_KEY'),
    STRATA_BEARER_KEYS: read('STRATA_BEARER_KEYS'),
    STRATA_OPERATORS: read('STRATA_OPERATORS'),
    STRATA_PUBLIC_ORIGIN: read('STRATA_PUBLIC_ORIGIN'),
  };
  return current;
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
