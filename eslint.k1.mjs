/**
 * K1: the D1 surface. ESLint cannot express "only `src/store/`", so the rule
 * block that says it lives here and not in `eslint.config.mjs` (§3, §5.1): a
 * site's own ESLint config imports it from the installed package as
 * `@nevrlabs/strata/eslint/k1`, and the repository's config imports this file.
 */

/** K1: the D1 surface belongs to `src/store/`. */
export const K1 = 'K1: D1 access belongs in src/store/.';
export const D1_SYNTAX = [
  { selector: "MemberExpression[object.name='env'][property.name='DB']", message: K1 },
  { selector: "MemberExpression[object.name='env'][property.value='DB']", message: K1 },
  // Dotted and computed (`db['prepare']`) calls alike.
  { selector: 'CallExpression[callee.property.name=/^(prepare|batch|exec|withSession)$/]', message: K1 },
  { selector: 'CallExpression[callee.property.value=/^(prepare|batch|exec|withSession)$/]', message: K1 },
  // `await import('cloudflare:workers')` would dodge `no-restricted-imports`.
  { selector: "ImportExpression[source.value='cloudflare:workers']", message: 'K1: only src/store/ reads env.' },
];

/** K1: only `src/store/` imports `env` from the Workers runtime module. */
export const ENV_IMPORT = {
  paths: [{ name: 'cloudflare:workers', importNames: ['env'], message: 'K1: only src/store/ reads env.' }],
};

/** K1 (design v0.8 L14): `bun:sqlite` is the Bun store's D1, allowed only in the Bun adapter files. */
export const BUN_SQLITE_IMPORT = {
  paths: [{ name: 'bun:sqlite', message: 'K1: bun:sqlite access belongs in src/store/bun-*.ts.' }],
};

/** The one Bun allowlist: the Bun store's adapter files and their ambient declaration. */
export const BUN_SQLITE_ALLOWED = ['src/store/bun-*.ts', 'src/bun/types.d.ts'];

/** K1 (design v0.8 L14, R1): the registry database's binding belongs in `src/store/registry/`. */
export const K1_REGISTRY = 'K1: REGISTRY access belongs in src/store/registry.';
export const REGISTRY_SYNTAX = [
  { selector: "MemberExpression[object.name='env'][property.name='REGISTRY']", message: K1_REGISTRY },
  { selector: "MemberExpression[object.name='env'][property.value='REGISTRY']", message: K1_REGISTRY },
];

/** The one registry allowlist: the registry store and its fixture mirror. */
export const REGISTRY_ALLOWED = ['src/store/registry/**'];
