// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): template-computed env access.
// A computed access through a variable (`const key = `REGISTRY`; env[key]`) is
// declined by name: the guard's regex cannot see it either, and whoever can
// alias the key can call anything.
export function violation(env: { REGISTRY: unknown }) {
  const same = env[`REGISTRY`]; // expect: no-restricted-syntax, K1
  return same;
}
