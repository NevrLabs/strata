// @ts-nocheck
// K1 positive fixture (design v0.8 L14, R1): the registry store's allowlist
// may read env.REGISTRY and call `.prepare(`; its mirror path is the guard's
// REGISTRY_EXCEPT and the lint's registry allowlist.
export function allowed(env: { REGISTRY: { prepare(sql: string): unknown } }) {
  const db = env.REGISTRY; // expect: none
  return db.prepare('SELECT 1'); // expect: none
}
