// @ts-nocheck
// K1 negative fixture (design v0.8 §11 C1): the compile route reading env.DB
// directly instead of going through src/store/compiler-ingest.ts.
export function violations(env: { DB: { prepare(sql: string): unknown } }) {
  const db = env.DB; // expect: no-restricted-syntax, K1
  const prepared = db.prepare('select 1'); // expect: no-restricted-syntax, K1
  return [db, prepared];
}
