/**
 * The Bun runtime bindings behind the `cloudflare:workers` shim (design v0.8
 * §2.1, §11 B2). One install per process: `initBunEnv()` opens
 * `<STRATA_DATA_DIR>/db.sqlite`, applies the migrations once before the
 * listener starts, and assembles the `env` object the store modules read.
 * Strings come from the process environment under the same names the Worker
 * uses.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { openBunDb, type BunD1Database, type BunDb } from './bun-db';
import { createFileStore, type BunFileStore } from './bun-files';
import { migrate } from './bun-migrate';

export interface BunEnv {
  DB: BunD1Database;
  FILES: BunFileStore;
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

let current: BunEnv | null = null;
let currentDb: BunDb | null = null;

export function initBunEnv(dataDir: string, migrationsDir = 'migrations'): BunEnv {
  if (!dataDir) throw new Error('STRATA_DATA_DIR is required (the directory holding db.sqlite and files/)');
  const filesDir = join(dataDir, 'files');
  mkdirSync(filesDir, { recursive: true });
  // A repeated initialisation releases the previous environment; a failed one releases its own.
  if (current) closeBunEnv();
  const db = openBunDb(join(dataDir, 'db.sqlite'));
  try {
    migrate(db.raw, migrationsDir);
  } catch (error) {
    db.close();
    throw error;
  }
  currentDb = db;
  current = {
    DB: db,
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
  currentDb?.close();
  currentDb = null;
  current = null;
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
