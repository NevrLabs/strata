import tseslint from 'typescript-eslint';

// K1's rules ship with the package (`eslint.k1.mjs`, exported as `./eslint/k1`).
import {
  BUN_SQLITE_ALLOWED,
  BUN_SQLITE_IMPORT,
  D1_SYNTAX,
  ENV_IMPORT,
  REGISTRY_ALLOWED,
  REGISTRY_BUN_TEST_ALLOWED,
  REGISTRY_CONTROL_ALLOWED,
  REGISTRY_DB_ALLOWED,
  REGISTRY_DB_IMPORT_PATTERNS,
  REGISTRY_DYNAMIC_IMPORT_SYNTAX,
  REGISTRY_IMPORT_PATTERNS,
  REGISTRY_OPENER_IMPORT_PATTERNS,
  REGISTRY_SYNTAX,
} from './eslint.k1.mjs';

/** Every script extension, so a `.js`/`.mjs`/`.tsx` file cannot step around K1. */
const EXT = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

/** Both store-only modules: the Workers `env` and the Bun store's `bun:sqlite` (design v0.8 L14). */
const STORE_IMPORTS = { paths: [...ENV_IMPORT.paths, ...BUN_SQLITE_IMPORT.paths] };

/** Fixtures take the same path decision as real source (design v0.8 L14). */
const FIXTURE_BUN_ALLOWED = BUN_SQLITE_ALLOWED.map((path) => `test/fixtures/${path}`);
const FIXTURE_REGISTRY_ALLOWED = REGISTRY_ALLOWED.map((path) => `test/fixtures/${path}`);

/** The store's Workers exceptions, including the registry store's test helper (R1). */
const STORE_FILES = [
  'src/store/**',
  'src/auth/sessions.ts',
  'test/setup.ts',
  'test/archive.ts',
  'test/sync/db.ts',
  'test/store/migration-0011.test.ts',
  // R3-3: runs the deploy workflow's own preflight SQL on the test D1, so the
  // `GLOB` match is proved, not the string; no store path reaches that query.
  'test/scripts/deploy-md-paths.test.ts',
  'test/registry/helpers.ts',
  // R2 (D10): the control tests' one reader of the REGISTRY binding.
  'test/control/env.ts',
];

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
      'no-restricted-syntax': ['error', ...D1_SYNTAX, ...REGISTRY_SYNTAX],
      'no-restricted-imports': ['error', { ...STORE_IMPORTS, patterns: REGISTRY_IMPORT_PATTERNS }],
    },
  },
  {
    // K1's Workers exceptions (design §7): the store, the pre-Reader session
    // lookup, and the test harness that applies migrations to the ephemeral D1.
    // `bun:sqlite` is not a Workers binding: it stays restricted here until the
    // one Bun allowlist below. `test/registry/helpers.ts` is the one registry
    // test file with the store's D1-syntax exception (F6).
    files: STORE_FILES,
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-imports': ['error', { ...BUN_SQLITE_IMPORT, patterns: REGISTRY_IMPORT_PATTERNS }],
    },
  },
  {
    // K1 (design v0.8 L14, R1): the store may read D1 but never `env.REGISTRY`
    // outside `src/store/registry/`; the allowlist block below is last.
    files: STORE_FILES,
    rules: { 'no-restricted-syntax': ['error', ...REGISTRY_SYNTAX] },
  },
  {
    // Auth routes and the middleware read OIDC vars and secrets from `env`
    // (design §5) and pass it to `src/auth/`; the syntax rules still forbid D1.
    // No other route sees `env`: they get `locals.refreshNow` (a capability) instead.
    files: ['src/auth/routes/**', 'src/plugin/middleware.ts'],
    rules: { 'no-restricted-imports': ['error', { ...BUN_SQLITE_IMPORT, patterns: REGISTRY_IMPORT_PATTERNS }] },
  },
  {
    // Tests import `env` to stage R2 objects (design §7); raw D1 stays forbidden,
    // and `bun:sqlite` stays restricted.
    files: ['test/**'],
    rules: { 'no-restricted-imports': ['error', { ...BUN_SQLITE_IMPORT, patterns: REGISTRY_IMPORT_PATTERNS }] },
  },
  {
    // K1 (F14): the registry store and its one test helper import the registry's
    // database and audit internals; every other module goes through the barrel.
    files: REGISTRY_DB_ALLOWED,
    rules: {
      'no-restricted-imports': [
        'error',
        { ...BUN_SQLITE_IMPORT, patterns: REGISTRY_OPENER_IMPORT_PATTERNS },
      ],
    },
  },
  {
    // K1 (F14): the control-plane entry (R2, design:1342) opens the Bun registry;
    // the raw database and audit builders stay restricted.
    files: REGISTRY_CONTROL_ALLOWED,
    rules: {
      'no-restricted-imports': ['error', { ...STORE_IMPORTS, patterns: REGISTRY_DB_IMPORT_PATTERNS }],
    },
  },
  {
    // K1 (F14): the Bun tests open the registry; the raw builders stay restricted.
    files: REGISTRY_BUN_TEST_ALLOWED,
    rules: {
      'no-restricted-imports': ['error', { ...BUN_SQLITE_IMPORT, patterns: REGISTRY_DB_IMPORT_PATTERNS }],
    },
  },
  {
    // Ignored by the normal run, reachable with `--no-ignore` so `scripts/guards.mjs`
    // can prove both K1 rules still fire.
    files: ['test/fixtures/**'],
    rules: {
      // The fixtures prove the import rule as well, so it is back on for them.
      'no-restricted-syntax': ['error', ...D1_SYNTAX, ...REGISTRY_SYNTAX],
      'no-restricted-imports': ['error', { ...STORE_IMPORTS, patterns: REGISTRY_IMPORT_PATTERNS }],
    },
  },
  {
    // The one Bun allowlist (design L14): `src/store/bun-*.ts`, the registry
    // opener and the ambient declaration, plus their fixture mirrors. Only
    // `bun:sqlite` is allowed; the Workers `env` import stays restricted.
    files: [...BUN_SQLITE_ALLOWED, ...FIXTURE_BUN_ALLOWED],
    rules: {
      'no-restricted-imports': ['error', { ...ENV_IMPORT, patterns: REGISTRY_IMPORT_PATTERNS }],
    },
  },
  {
    // The one registry allowlist (design v0.8 L14, R1): the registry store and
    // its fixture mirror. Load-bearing last: the fixture block above restricts
    // syntax, this keeps only the dynamic-import refusals (G2c) for the
    // allowlisted paths — `env.REGISTRY` and D1 syntax are the store's alone.
    files: [...REGISTRY_ALLOWED, ...FIXTURE_REGISTRY_ALLOWED, 'test/setup.ts', 'test/control/env.ts'],
    rules: { 'no-restricted-syntax': ['error', ...REGISTRY_DYNAMIC_IMPORT_SYNTAX] },
  },
];
