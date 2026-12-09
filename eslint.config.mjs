import tseslint from 'typescript-eslint';

/** K1: the D1 surface belongs to `src/store/`. */
const K1 = 'K1: D1 access belongs in src/store/.';
const D1_SYNTAX = [
  { selector: "MemberExpression[object.name='env'][property.name='DB']", message: K1 },
  { selector: "MemberExpression[object.name='env'][property.value='DB']", message: K1 },
  // Dotted and computed (`db['prepare']`) calls alike.
  { selector: 'CallExpression[callee.property.name=/^(prepare|batch|exec|withSession)$/]', message: K1 },
  { selector: 'CallExpression[callee.property.value=/^(prepare|batch|exec|withSession)$/]', message: K1 },
  // `await import('cloudflare:workers')` would dodge `no-restricted-imports`.
  { selector: "ImportExpression[source.value='cloudflare:workers']", message: 'K1: only src/store/ reads env.' },
];

/** Every script extension, so a `.js`/`.mjs`/`.tsx` file cannot step around K1. */
const EXT = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

/** K1: only `src/store/` imports `env` from the Workers runtime module. */
const ENV_IMPORT = {
  paths: [{ name: 'cloudflare:workers', importNames: ['env'], message: 'K1: only src/store/ reads env.' }],
};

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
    // ESLint cannot parse `.astro`; `scripts/guards.mjs` scans those frontmatter
    // blocks for the same K1 patterns.
    files: [`src/**/*.${EXT}`, `scripts/**/*.${EXT}`, `*.${EXT}`, `test/**/*.${EXT}`],
    rules: {
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', ENV_IMPORT],
    },
  },
  {
    // K1's exceptions (design §7): the store, the pre-Reader session lookup, and
    // the test harness that applies migrations to the ephemeral D1.
    files: ['src/store/**', 'src/auth/sessions.ts', 'test/setup.ts', 'test/archive.ts', 'test/sync/db.ts'],
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-imports': 'off' },
  },
  {
    // Auth routes and the middleware read OIDC vars and secrets from `env`
    // (design §5) and pass it to `src/auth/`; the syntax rules still forbid D1.
    // No other route sees `env`: they get `locals.refreshNow` (a capability) instead.
    files: ['src/auth/routes/**', 'src/middleware.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // Tests import `env` to stage R2 objects (design §7); raw D1 stays forbidden.
    files: ['test/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // Ignored by the normal run, reachable with `--no-ignore` so `scripts/guards.mjs`
    // can prove both K1 rules still fire.
    files: ['test/fixtures/**'],
    rules: {
      // The fixtures prove the import rule as well, so it is back on for them.
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', ENV_IMPORT],
    },
  },
];
