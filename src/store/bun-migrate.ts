/**
 * Spike #46b-1: the migration runner for the Bun SQLite database. Applies
 * `migrations/*.sql` in name order, one synchronous transaction per file plus
 * its ledger row; refuses drifted history; verifies foreign keys and checks.
 *
 * The SQLite connection itself stays private to `bun-db.ts` (#66): the runner
 * takes a structural handle that only that module hands it.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
  finalize?(): unknown;
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  run(sql: string, ...params: unknown[]): unknown;
  transaction<T>(fn: () => T): () => T;
  close?(): unknown;
}

export interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

const LEDGER = 'strata_migrations';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** D1 parity: every Bun connection carries foreign_keys=ON, verified. */
export function ensureForeignKeys(sqlite: SqliteDatabase): void {
  sqlite.run('PRAGMA foreign_keys = ON');
  const statement = sqlite.prepare('PRAGMA foreign_keys');
  try {
    const row = statement.get() as { foreign_keys?: number } | null;
    if (Number(row?.foreign_keys) !== 1) throw new Error('PRAGMA foreign_keys=ON was not accepted');
  } finally {
    statement.finalize?.();
  }
}

function queryAll<T>(sqlite: SqliteDatabase, sql: string): T[] {
  const statement = sqlite.prepare(sql);
  try {
    return statement.all() as T[];
  } finally {
    statement.finalize?.();
  }
}

export function loadMigrations(dir = 'migrations'): Migration[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => {
      const bytes = readFileSync(join(dir, name));
      return { name, sql: bytes.toString('utf8'), checksum: sha256(bytes) };
    });
}

/**
 * One ledger entry is one immutable name+checksum. Existing ledger entries
 * must be an ordered prefix of the files; anything else is history drift.
 */
export function applyMigrations(sqlite: SqliteDatabase, migrations: readonly Migration[]): string[] {
  ensureForeignKeys(sqlite);
  sqlite.run(
    `CREATE TABLE IF NOT EXISTS ${LEDGER} (
       name TEXT PRIMARY KEY,
       checksum TEXT NOT NULL,
       applied_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
  );
  const applied = queryAll<{ name: string; checksum: string }>(
    sqlite,
    `SELECT name, checksum FROM ${LEDGER} ORDER BY rowid`,
  );
  if (applied.length > migrations.length) {
    throw new Error(`migration history drift: ledger has ${applied.length} entries, ${migrations.length} files`);
  }
  for (let index = 0; index < applied.length; index += 1) {
    const entry = applied[index];
    const file = migrations[index];
    if (file?.name !== entry.name) {
      throw new Error(
        `migration history drift: ledger entry ${entry.name} does not match ${file?.name ?? 'no file'} at position ${index}`,
      );
    }
    if (file.checksum !== entry.checksum) {
      throw new Error(`migration history drift: ${entry.name} checksum differs from the ledger`);
    }
  }

  const pending = migrations.slice(applied.length);
  const insert = sqlite.prepare(`INSERT INTO ${LEDGER} (name, checksum) VALUES (?, ?)`);
  try {
    for (const migration of pending) {
      sqlite.transaction(() => {
        sqlite.run(migration.sql);
        insert.run(migration.name, migration.checksum);
      })();
    }
  } finally {
    insert.finalize?.();
  }

  const violations = queryAll<Record<string, unknown>>(sqlite, 'PRAGMA foreign_key_check');
  if (violations.length > 0) {
    throw new Error(`foreign_key_check is not empty: ${JSON.stringify(violations.slice(0, 3))}`);
  }
  return pending.map((migration) => migration.name);
}

export function migrate(sqlite: SqliteDatabase, dir = 'migrations'): string[] {
  return applyMigrations(sqlite, loadMigrations(dir));
}
