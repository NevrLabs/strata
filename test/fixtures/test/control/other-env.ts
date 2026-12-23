// R2 fix round 1 (G6): a test-path env.REGISTRY read is not in the lint
// allowlist (eslint.config.mjs lists only test/control/env.ts).
export function violation(env: { REGISTRY: unknown }) {
  const r = env.REGISTRY; // expect: no-restricted-syntax, K1
  return r;
}
