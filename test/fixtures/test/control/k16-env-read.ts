// R2 fix round 1 (D9, K16): in test/** only an environment read of the key is
// reported; a literal key name is fixture setup and is not.
export const literal = { STRATA_BEARER_KEYS: 'test-k1:literal' }; // expect: none

export function read(env: { STRATA_BEARER_KEYS?: string }) {
  return env.STRATA_BEARER_KEYS; // expect: K16
}
