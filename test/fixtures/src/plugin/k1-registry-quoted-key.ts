// @ts-nocheck
// K1 negative fixture (F16): a destructuring that names the key as a literal.
export function violation(env: { REGISTRY: unknown }) {
  const { 'REGISTRY': db } = env; // expect: no-restricted-syntax, K1
  return db;
}
