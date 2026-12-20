import tseslint from 'typescript-eslint';

// K1's rules ship with the package (`eslint.k1.mjs`, exported as `./eslint/k1`).
import { BUN_SQLITE_ALLOWED, BUN_SQLITE_IMPORT, D1_SYNTAX, ENV_IMPORT } from './eslint.k1.mjs';

/** Every script extension, so a `.js`/`.mjs`/`.tsx` file cannot step around K1. */
const EXT = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

/** Both store-only modules: the Workers `env` and the Bun store's `bun:sqlite` (design v0.8 L14). */
const STORE_IMPORTS = { paths: [...ENV_IMPORT.paths, ...BUN_SQLITE_IMPORT.paths] };

/** Fixtures take the same path decision as real source (design v0.8 L14). */
const FIXTURE_BUN_ALLOWED = BUN_SQLITE_ALLOWED.map((path) => `test/fixtures/${path}`);

export default [
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      '.astro/**',
      '.wrangler/**',
      '.worker-snapshot/**',
      'worker-configuration.d.ts',
      // K1's negative fixture: `scripts/guards.mjs` proves the rules fire on it.
      'test/fixtures/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    // `_event`-style unused parameters are the Workers signature convention.
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Astro and the Workers test pool both hand types over through a
    // triple-slash reference; there is no import form for them.
    files: ['**/*.d.ts'],
    rules: { '@typescript-eslint/triple-slash-reference': 'off' },
  },
  {
    // ESLint cannot parse `.astro`; `scripts/guards.mjs` scans those script blocks
    // for the same K1 patterns.
    files: [`src/**/*.${EXT}`, `cli/**/*.${EXT}`, `scripts/**/*.${EXT}`, `*.${EXT}`, `test/**/*.${EXT}`],
    rules: {
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', STORE_IMPORTS],
    },
  },
  {
    // K1's Workers exceptions (design §7): the store, the pre-Reader session
    // lookup, and the test harness that applies migrations to the ephemeral D1.
    // `bun:sqlite` is not a Workers binding: it stays restricted here until the
    // one Bun allowlist below.
    files: [
      'src/store/**',
      'src/auth/sessions.ts',
      'test/setup.ts',
      'test/archive.ts',
      'test/sync/db.ts',
      'test/store/migration-0011.test.ts',
    ],
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-imports': ['error', BUN_SQLITE_IMPORT] },
  },
  {
    // Auth routes and the middleware read OIDC vars and secrets from `env`
    // (design §5) and pass it to `src/auth/`; the syntax rules still forbid D1.
    // No other route sees `env`: they get `locals.refreshNow` (a capability) instead.
    files: ['src/auth/routes/**', 'src/plugin/middleware.ts'],
    rules: { 'no-restricted-imports': ['error', BUN_SQLITE_IMPORT] },
  },
  {
    // Tests import `env` to stage R2 objects (design §7); raw D1 stays forbidden,
    // and `bun:sqlite` stays restricted.
    files: ['test/**'],
    rules: { 'no-restricted-imports': ['error', BUN_SQLITE_IMPORT] },
  },
  {
    // Ignored by the normal run, reachable with `--no-ignore` so `scripts/guards.mjs`
    // can prove both K1 rules still fire.
    files: ['test/fixtures/**'],
    rules: {
      // The fixtures prove the import rule as well, so it is back on for them.
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', STORE_IMPORTS],
    },
  },
  {
    // The one Bun allowlist (design L14): `src/store/bun-*.ts` and the ambient
    // declaration, plus their fixture mirrors. Only `bun:sqlite` is allowed;
    // the Workers `env` import stays restricted.
    files: [...BUN_SQLITE_ALLOWED, ...FIXTURE_BUN_ALLOWED],
    rules: { 'no-restricted-imports': ['error', ENV_IMPORT] },
  },
];
