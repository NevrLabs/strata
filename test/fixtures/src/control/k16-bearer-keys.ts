// @ts-nocheck
// K16 negative fixture (design v0.8 D9, §11 R2): a control-plane module reads
// the bearer keys — only src/auth/cli-bearer.ts may.
export function violation(env: { STRATA_BEARER_KEYS?: string }) {
  return env.STRATA_BEARER_KEYS; // expect: K16
}
