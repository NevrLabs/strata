// R2 fix round 1 (D9, K16): in test/** an environment read of the key is
// reported (the guard's self-test proves a literal key name is not).
export function read(env: { STRATA_BEARER_KEYS?: string }) {
  return env.STRATA_BEARER_KEYS; // expect: K16
}
