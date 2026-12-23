/**
 * The D1-shaped object over `bun:sqlite` that the existing store modules
 * consume (design v0.8 §11 B1; spike #46b-1 proved it, research #51 §1).
 * Promises outside, synchronous SQLite calls inside; a batch is one synchronous
 * transaction. `src/store/` is untouched and AGENTS.md's rule holds: this is
 * the store's own database access.
 */
import { closeSync, lstatSync, openSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { resolve, sep } from 'node:path';

import { Database } from 'bun:sqlite';

import {
  applyMigrations,
  ensureForeignKeys,
  migrate,
  type Migration,
  type SqliteDatabase,
} from './bun-migrate';

export type { SqliteDatabase, SqliteStatement } from './bun-migrate';

export interface BunMeta {
  changes: number;
  last_row_id: number;
}

export interface BunResult<T = unknown> {
  success: true;
  results: T[];
  meta: BunMeta;
}

export interface BunPreparedStatement {
  bind(...values: unknown[]): BunPreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<BunResult<T>>;
  run(): Promise<BunResult<never>>;
}

export interface BunD1Database {
  prepare(sql: string): BunPreparedStatement;
  batch<T = unknown>(statements: readonly BunPreparedStatement[]): Promise<BunResult<T>[]>;
}

/** #66: no exported type exposes the owner connection; shutdown and migration go through this module. */
const connections = new WeakMap<BunD1Database, SqliteDatabase>();

const firstKeyword = (sql: string): string => {
  const stripped = sql.replace(/^\s*(?:(?:--[^\n]*\n?|\/\*[\s\S]*?\*\/)\s*)*/, '');
  return (/^([A-Za-z]+)/.exec(stripped)?.[1] ?? '').toUpperCase();
};

const statementKind = (sql: string): { read: boolean; returning: boolean } => {
  const keyword = firstKeyword(sql);
  const returning = /\bRETURNING\b/i.test(sql);
  const write = ['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(keyword);
  // No current WITH writes exist; all WITH statements in the ledger are SELECTs.
  const read = !write && ['SELECT', 'PRAGMA', 'VALUES', 'EXPLAIN', 'WITH'].includes(keyword);
  return { read, returning };
};

/** Existing catches match /UNIQUE constraint failed/i on the message. */
function translate(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/UNIQUE constraint failed/i.test(message)) return error instanceof Error ? error : new Error(message);
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  if (code === 'SQLITE_CONSTRAINT_UNIQUE' || /SQLITE_CONSTRAINT_UNIQUE/i.test(message)) {
    return new Error(`UNIQUE constraint failed: ${message}`);
  }
  return error instanceof Error ? error : new Error(message);
}

const runningUid = (): number => (process.getuid ? process.getuid() : -1);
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

function ensurePrivateAncestors(path: string, label: string): void {
  const resolved = resolve(path);
  const parts = resolved.split(sep).filter(Boolean);
  let current = resolved.startsWith(sep) ? sep : '';
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = current === sep || current === '' ? `${current}${parts[index]}` : `${current}${sep}${parts[index]}`;
    const info = inspect(current);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      throw new Error(`bun-env: refusing ${label} ${path}: parent ${current} is a symlink`);
    }
    if (!info.isDirectory()) {
      throw new Error(`bun-env: refusing ${label} ${path}: parent ${current} is not a directory`);
    }
    if ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0) {
      throw new Error(
        `bun-env: refusing ${label} ${path}: parent ${current} has group/other write permissions (${modeOf(info)})`,
      );
    }
  }
}

/**
 * F14/#66: a directory must exist, not be a symlink, be ours with no
 * group/other bits, and sit under no symlinked or shared-writable parent (a
 * parent another account can swap the tree through). One implementation for
 * the site's tree and the registry's.
 */
export function ensurePrivateDirectory(path: string, label: string): void {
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
  ensurePrivateAncestors(path, label);
}

/**
 * F14/#66: the three private-file checks — a real regular file, not a symlink,
 * ours with no group/other bits — and creation at 0o600 when absent. One
 * implementation for `initBunEnv` and the registry's Bun opener.
 */
export function ensurePrivateDatabaseFile(path: string, label: string): void {
  const existing = inspect(path);
  if (!existing) {
    const fd = openSync(path, 'wx', 0o600);
    closeSync(fd);
  }
  const info = existing ?? lstatSync(path);
  if (info.isSymbolicLink()) throw new Error(`bun-env: refusing ${label} ${path}: is a symlink`);
  if (!info.isFile()) throw new Error(`bun-env: refusing ${label} ${path}: is not a regular file`);
  if (info.uid !== runningUid()) {
    throw new Error(`bun-env: refusing ${label} ${path}: is owned by uid ${info.uid}, not ${runningUid()}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`bun-env: refusing ${label} ${path}: has group/other permissions (${modeOf(info)})`);
  }
}

const isInsert = (sql: string): boolean => ['INSERT', 'REPLACE'].includes(firstKeyword(sql));

/** Which connection prepared a statement, checked by identity in `batch` (#66). */
const ownerOf = new WeakMap<BunStatement, SqliteDatabase>();

class BunStatement implements BunPreparedStatement {
  // `#private`, not a parameter property: the owner connection must not be a
  // reachable property of a statement (#66).
  #sqlite: SqliteDatabase;
  #sql: string;
  #params: readonly unknown[];

  constructor(sqlite: SqliteDatabase, sql: string, params: readonly unknown[] = []) {
    ownerOf.set(this, sqlite);
    this.#sqlite = sqlite;
    this.#sql = sql;
    this.#params = params;
  }

  bind(...values: unknown[]): BunPreparedStatement {
    return new BunStatement(this.#sqlite, this.#sql, values);
  }

  async first<T>(): Promise<T | null> {
    const statement = this.#sqlite.prepare(this.#sql);
    try {
      const row = statement.get(...this.#params) as Record<string, unknown> | null | undefined;
      return row == null ? null : ({ ...row } as T);
    } catch (error) {
      throw translate(error);
    } finally {
      statement.finalize?.();
    }
  }

  async all<T>(): Promise<BunResult<T>> {
    const { rows, changes, lastRowId } = this.executeSync();
    return { success: true, results: rows as T[], meta: { changes, last_row_id: lastRowId } };
  }

  async run(): Promise<BunResult<never>> {
    const { changes, lastRowId } = this.executeSync();
    return { success: true, results: [], meta: { changes, last_row_id: lastRowId } };
  }

  executeSync(): { rows: unknown[]; changes: number; lastRowId: number } {
    const statement = this.#sqlite.prepare(this.#sql);
    try {
      const kind = statementKind(this.#sql);
      if (kind.read || kind.returning) {
        const raw = (statement.all(...this.#params) as Record<string, unknown>[] | null) ?? [];
        const rows = raw.map((row) => ({ ...row }));
        if (!kind.returning) return { rows, changes: 0, lastRowId: 0 };
        return { rows, ...this.writeMeta() };
      }
      statement.run(...this.#params);
      return { rows: [], ...this.writeMeta() };
    } catch (error) {
      throw translate(error);
    } finally {
      statement.finalize?.();
    }
  }

  /** Read changes()/last_insert_rowid() on this connection immediately after the write. */
  private writeMeta(): { changes: number; lastRowId: number } {
    const statement = this.#sqlite.prepare(
      'SELECT changes() AS changes, last_insert_rowid() AS last_row_id',
    );
    try {
      const row = statement.get() as { changes: number; last_row_id: number };
      const changes = Number(row.changes);
      const lastRowId = Number(row.last_row_id);
      if (!Number.isSafeInteger(changes) || !Number.isSafeInteger(lastRowId)) {
        throw new Error('sqlite returned an unsafe change count or row id');
      }
      return { changes, lastRowId: isInsert(this.#sql) && changes > 0 ? lastRowId : 0 };
    } finally {
      statement.finalize?.();
    }
  }
}

export function openBunDb(location = ':memory:'): BunD1Database {
  const raw = new Database(location) as unknown as SqliteDatabase;
  ensureForeignKeys(raw);
  // One batch is one transaction (D1 parity): a statement that throws rolls
  // back the ones before it, so a refused write leaves nothing behind. Every
  // statement is checked against this connection before any runs: a foreign
  // statement would otherwise run on its own connection outside this
  // transaction, committing a write this batch then rolls back here.
  const batch = async <T>(statements: readonly BunPreparedStatement[]): Promise<BunResult<T>[]> => {
    const checked = statements.map((statement) => {
      if (!(statement instanceof BunStatement)) throw new Error('batch expects statements from this database');
      // Looked up here, by identity: the connection is never handed to a caller-supplied statement (#66).
      if (ownerOf.get(statement) !== raw) throw new Error('batch refuses a statement from another connection');
      return statement;
    });
    return raw.transaction(() =>
      checked.map((statement): BunResult<T> => {
        const { rows, changes, lastRowId } = statement.executeSync();
        return { success: true, results: rows as T[], meta: { changes, last_row_id: lastRowId } };
      }),
    )();
  };
  const database: BunD1Database = { prepare: (sql) => new BunStatement(raw, sql), batch };
  connections.set(database, raw);
  return database;
}

function connectionOf(db: BunD1Database): SqliteDatabase {
  const raw = connections.get(db);
  if (!raw) throw new Error('bun-db: refusing an unknown database handle');
  return raw;
}

/** #66: shutdown stays in this module; callers hold only the `prepare`/`batch` facade. */
export function closeBunDb(db: BunD1Database): void {
  const raw = connectionOf(db);
  raw.close?.();
  connections.delete(db);
}

/** #66: migrations run through the module's own connection, never a handle on the binding. */
export function migrateBunDb(db: BunD1Database, dir = 'migrations'): string[] {
  return migrate(connectionOf(db), dir);
}

export function applyBunMigrations(db: BunD1Database, migrations: readonly Migration[]): string[] {
  return applyMigrations(connectionOf(db), migrations);
}

/** Migration test seam: run one migration file's SQL in a transaction on the module's connection. */
export function runBunMigrationSql(db: BunD1Database, sql: string): void {
  const raw = connectionOf(db);
  raw.transaction(() => {
    raw.run(sql);
  })();
}
