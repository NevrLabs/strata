// R2 fix round 1 (D9, K16): a key name read in a scripts/ file is reported.
export function violation(env: { STRATA_BEARER_KEYS?: string }) {
  return env.STRATA_BEARER_KEYS; // expect: K16
}
