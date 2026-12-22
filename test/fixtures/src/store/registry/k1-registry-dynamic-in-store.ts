// @ts-nocheck
// K1 negative fixture (G2c, RV3): from inside the store the internals are
// `./db` and `./audit`, so no `registry/` segment names them; the guard
// resolves a dynamic import's literal path against the file, and a dynamic load
// of an internal is refused even in the owner. Static imports stay legal
// (`allowed.ts`).
export const load = () => import('./db'); // expect: K1
export const loadAudit = () => import('./audit'); // expect: K1
