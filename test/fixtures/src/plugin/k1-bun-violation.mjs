// @ts-nocheck
import { Database } from 'bun:sqlite'; // expect: no-restricted-imports, K1
import * as sqlite from 'bun:sqlite'; // expect: no-restricted-imports, K1
import { // expect: no-restricted-imports
  Database as MultilineDatabase,
} from 'bun:sqlite'; // expect: K1
export * from 'bun:sqlite'; // expect: no-restricted-imports, K1
export { Database as SqliteDatabase } from 'bun:sqlite'; // expect: no-restricted-imports, K1

// K1 fixture for the Bun store's database module (design v0.8 L14): `bun:sqlite`
// belongs in `src/store/bun-*.ts` like `env.DB`. The path mirrors a source file
// (`src/plugin/`), so `scripts/guards.mjs` rule 4 reads it where it applies, and
// the lint's `no-restricted-imports` proves the path rule. Plain JavaScript:
// never imported; the normal lint run ignores it.
export const open = (location = ':memory:') => new sqlite.Database(location);
export const prepare = (sql) => new Database(':memory:').prepare(sql);
export const multiline = () => new MultilineDatabase(':memory:');

// Dynamic import and require: a literal, a no-substitution template, and a
// specifier on the next line. The lint does not see these; the guard's syntax
// scan does.
export const dynamicLiteral = () => import('bun:sqlite'); // expect: K1
export const dynamicTemplate = () => import(`bun:sqlite`); // expect: K1
export const dynamicNextLine = () =>
  import(
    'bun:sqlite' // expect: K1
  );
export const requiredLiteral = () => require('bun:sqlite'); // expect: K1
export const requiredTemplate = () => require(`bun:sqlite`); // expect: K1
export const requiredNextLine = () =>
  require(
    'bun:sqlite' // expect: K1
  );
