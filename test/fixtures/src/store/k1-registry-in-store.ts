// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): a store file outside registry/
// reading env.REGISTRY. The guard's `EXCEPT` lets src/store/ through, so the
// K1_REGISTRY clause is what reports this line.
export function violation(env: { REGISTRY: unknown }) {
  const db = env.REGISTRY; // expect: no-restricted-syntax, K1
  return db;
}
