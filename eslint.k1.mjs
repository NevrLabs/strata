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

/** The one Bun allowlist: the Bun store's adapter files, the registry opener and their ambient declaration. */
export const BUN_SQLITE_ALLOWED = [
  'src/store/bun-*.ts',
  'src/store/registry/bun-registry.ts',
  'src/bun/types.d.ts',
];

/** K1 (design v0.8 L14, R1): the registry database's binding belongs in `src/store/registry/`. */
export const K1_REGISTRY = 'K1: REGISTRY access belongs in src/store/registry.';
/** A template literal hides the key from the regex, so every computed access on `env` is refused outside the store. */
export const K1_REGISTRY_TEMPLATE =
  'K1: computed access to env through a template literal is refused outside src/store/registry/ (the key cannot be seen); read the binding by name.';
export const K1_REGISTRY_DYNAMIC_IMPORT =
  'K1: registry internals are imported statically only (the database and audit builder by src/store/registry/, openBunRegistry by src/control/ and test/bun/); a dynamic import is refused everywhere.';
/** G2c: the two dynamic-import refusals. A computed specifier cannot be inspected, so both are refused everywhere — even inside the store's allowlist. */
export const REGISTRY_DYNAMIC_IMPORT_SYNTAX = [
  // `no-restricted-imports` reads no `ImportExpression`: a dynamic import would dodge
  // every pattern below. Registry internals are imported statically, nowhere else.
  {
    selector:
      'ImportExpression[source.value=/(^|\\/)registry\\/(db|audit|bun-registry)(\\.[cm]?[jt]sx?)?$/]',
    message: K1_REGISTRY_DYNAMIC_IMPORT,
  },
  // G2a: a no-substitution template literal has no `source.value`; refused like the quoted form.
  {
    selector: "ImportExpression[source.type='TemplateLiteral']",
    message: K1_REGISTRY_DYNAMIC_IMPORT,
  },
];

export const REGISTRY_SYNTAX = [
  { selector: "MemberExpression[object.name='env'][property.name='REGISTRY']", message: K1_REGISTRY },
  { selector: "MemberExpression[object.name='env'][property.value='REGISTRY']", message: K1_REGISTRY },
  {
    selector: "MemberExpression[object.name='env'][computed=true][property.type='TemplateLiteral']",
    message: K1_REGISTRY_TEMPLATE,
  },
  {
    selector:
      "VariableDeclarator[id.type='ObjectPattern'][init.name='env']:has(Property[key.name='REGISTRY'])",
    message: K1_REGISTRY,
  },
  // `const { 'REGISTRY': db } = env` names the key as a literal.
  {
    selector:
      "VariableDeclarator[id.type='ObjectPattern'][init.name='env']:has(Property[key.value='REGISTRY'])",
    message: K1_REGISTRY,
  },
  // G2b: the same destructuring in an assignment, not a declaration.
  {
    selector:
      "AssignmentExpression[left.type='ObjectPattern'][right.name='env']:has(Property[key.name='REGISTRY'])",
    message: K1_REGISTRY,
  },
  {
    selector:
      "AssignmentExpression[left.type='ObjectPattern'][right.name='env']:has(Property[key.value='REGISTRY'])",
    message: K1_REGISTRY,
  },
  ...REGISTRY_DYNAMIC_IMPORT_SYNTAX,
];

/** The one registry allowlist: the registry store and its fixture mirror. */
export const REGISTRY_ALLOWED = ['src/store/registry/**'];

/** K1 (F14, G3): the registry's raw database and audit internals belong to the store and its one test helper. */
export const REGISTRY_DB_ALLOWED = ['src/store/registry/**', 'test/registry/helpers.ts'];
/** K1 (F14, G3): the Bun registry opener belongs to the control plane (R2's entry). */
export const REGISTRY_CONTROL_ALLOWED = ['src/control/**'];
/** K1 (F14, G3): and its Bun tests. */
export const REGISTRY_BUN_TEST_ALLOWED = ['test/bun/**'];

/**
 * K1 (F14): the registry's raw database and audit builders stay inside the registry store.
 * The patterns match the specifier's tail, so a route-relative `../../store/registry/db`
 * and a store-relative `./registry/db` are refused like the fixture's `../../src/store/registry/db`.
 */
export const K1_REGISTRY_DB_IMPORT =
  'K1: only src/store/registry/ and test/registry/helpers.ts import the registry database or audit internals.';
/** K1 (F14): the Bun registry opener belongs to the control plane (R2's entry) and its Bun tests. */
export const K1_REGISTRY_OPENER_IMPORT = 'K1: only src/control/ and test/bun/ import openBunRegistry.';
export const REGISTRY_DB_IMPORT_PATTERNS = [
  { regex: '(^|/)registry/(db|audit)(\\.[cm]?[jt]sx?)?$', message: K1_REGISTRY_DB_IMPORT },
];
export const REGISTRY_OPENER_IMPORT_PATTERNS = [
  {
    regex: '(^|/)registry/bun-registry(\\.[cm]?[jt]sx?)?$',
    importNames: ['openBunRegistry'],
    message: K1_REGISTRY_OPENER_IMPORT,
  },
];
export const REGISTRY_IMPORT_PATTERNS = [
  ...REGISTRY_DB_IMPORT_PATTERNS,
  ...REGISTRY_OPENER_IMPORT_PATTERNS,
];
