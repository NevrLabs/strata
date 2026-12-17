import { Database } from 'bun:sqlite'; // expect: no-restricted-imports
import * as sqlite from 'bun:sqlite'; // expect: K1

// K1 fixture for the Bun store's database module (design v0.8 L14): `bun:sqlite`
// belongs in `src/store/` like `env.DB`. The path mirrors a source file
// (`src/plugin/`), so `scripts/guards.mjs` rule 4 reads it where it applies,
// and the lint's `no-restricted-imports` proves the path rule on line 1. Plain
// JavaScript: the root type-check reads this file. Never imported; the normal
// lint run ignores it.
export const open = (location = ':memory:') => new sqlite.Database(location);
export const prepare = (db, sql) => new Database(':memory:').prepare(sql);
