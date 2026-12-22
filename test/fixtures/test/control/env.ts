// R2 fix round 1 (D9): the exact fixture-setup path test/control/env.ts is
// allowed to name the binding; the exception is anchored, not a prefix.
export function allowed(env: { STRATA_BEARER_KEYS?: string }) {
  return env.STRATA_BEARER_KEYS; // expect: none
}
