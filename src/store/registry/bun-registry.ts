/**
 * R1 (design v0.8 §4.1, L14, §11): the registry's Bun opener. The registry's
 * code is the only code that opens `registry.db`: it validates the private
 * tree and file, applies `migrations/registry/*.sql` through `migrate()`, and
 * returns only `{ prepare, batch }` — never the owner handle. The control
 * plane (R2's entry, design:1342) is its only production caller.
 */
import { join, resolve } from 'node:path';

import {
  closeBunDb,
  ensurePrivateDatabaseFile,
  ensurePrivateDirectory,
  migrateBunDb,
  openBunDb,
  type BunD1Database,
} from '../bun-db';
import { defaultRegistryMigrations } from '../bun-env';

/** The handles this module opened, kept privately so shutdown can close them. */
const openHandles = new Set<BunD1Database>();

export function openBunRegistry(
  dataDir: string,
  migrationsDir = defaultRegistryMigrations(),
): BunD1Database {
  if (!dataDir) throw new Error('the registry data directory is required');
  const root = resolve(dataDir);
  ensurePrivateDirectory(root, 'data directory');
  const dbPath = join(root, 'registry.db');
  ensurePrivateDatabaseFile(dbPath, 'registry database file');
  const db = openBunDb(dbPath);
  try {
    migrateBunDb(db, migrationsDir);
  } catch (error) {
    closeBunDb(db);
    throw error;
  }
  openHandles.add(db);
  const { prepare, batch } = db;
  return { prepare, batch };
}

/** G7: close every registry handle this process opened (shutdown's explicit close). */
export function closeOpenRegistries(): void {
  for (const handle of openHandles) closeBunDb(handle);
  openHandles.clear();
}
