// @ts-nocheck
// K1 negative fixture (G2b): destructuring `env` in an assignment (not a
// declaration) is refused by ESLint's AssignmentExpression selectors and by
// the guard's `K1_REGISTRY` regex.
export function violation(env: { REGISTRY: unknown }) {
  let db: unknown;
  ({ REGISTRY: db } = env); // expect: no-restricted-syntax, K1
  return db;
}
