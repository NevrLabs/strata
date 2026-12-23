// @ts-nocheck
// K16 negative fixture (design v0.8 D9, §11 R2): a control-plane module reads
// the registry's sealing key — only src/store/registry/secrets.ts may.
export function violation(env: { STRATA_REGISTRY_KEY?: string }) {
  return env.STRATA_REGISTRY_KEY; // expect: K16
}
