import { Database, Statement } from 'bun:sqlite'; // expect: no-restricted-imports
import type { Database as Db } from 'bun:sqlite'; // expect: K1

// K1 fixture for the Bun store's database module (design v0.8 L14): `bun:sqlite`
// belongs in `src/store/` like `env.DB`. The path mirrors a source file
// (`src/plugin/`), so `scripts/guards.mjs` rule 4 reads it where it applies,
// and the lint's `no-restricted-imports` proves the path rule on line 1. Never
// imported; the normal lint run ignores it.
export const open = (location = ':memory:'): Database => new Database(location);
export const prepare = (db: Database, sql: string): Statement => db.prepare(sql);
export type { Db };
