// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): a control-plane module calling
// `.prepare(` directly.
export function violation(db: { prepare(sql: string): unknown }) {
  return db.prepare('SELECT 1'); // expect: no-restricted-syntax, K1
}
