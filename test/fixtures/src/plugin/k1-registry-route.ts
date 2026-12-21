// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): a route reading env.REGISTRY.
// Excluded from the normal lint run and never imported.
export function violations(env: { REGISTRY: unknown }) {
  const db = env.REGISTRY; // expect: no-restricted-syntax, K1
  const same = env['REGISTRY']; // expect: no-restricted-syntax, K1
  return [db, same];
}
