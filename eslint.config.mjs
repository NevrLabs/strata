import tseslint from 'typescript-eslint';

/** K1: the D1 surface belongs to `src/store/`. */
const D1_SYNTAX = [
  { selector: "MemberExpression[object.name='env'][property.name='DB']", message: 'K1: D1 access belongs in src/store/.' },
  { selector: "MemberExpression[object.name='env'][property.value='DB']", message: 'K1: D1 access belongs in src/store/.' },
  {
    selector: "CallExpression[callee.property.name=/^(prepare|batch|exec|withSession)$/]",
    message: 'K1: D1 access belongs in src/store/.',
  },
];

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
    files: ['src/**/*.ts', 'scripts/**/*.mjs', '*.mjs', '*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', ENV_IMPORT],
    },
  },
  {
    // Tests may reach `env` for R2 fixtures, but never run raw D1: the syntax
    // rules still apply.
    files: ['test/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...D1_SYNTAX] },
  },
  {
    // K1's exceptions (design §7): the store, the pre-Reader session lookup, and
    // the test harness that applies migrations to the ephemeral D1.
    files: ['src/store/**', 'src/auth/sessions.ts', 'test/setup.ts'],
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-imports': 'off' },
  },
  {
    // Ignored by the normal run, reachable with `--no-ignore` so `scripts/guards.mjs`
    // can prove both K1 rules still fire.
    files: ['test/fixtures/**'],
    rules: {
      'no-restricted-syntax': ['error', ...D1_SYNTAX],
      'no-restricted-imports': ['error', ENV_IMPORT],
    },
  },
];
