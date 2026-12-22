// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): destructuring env is refused —
// every property of env is store-only by K1's own rule.
export function violation(env: { REGISTRY: unknown }) {
  const { REGISTRY } = env; // expect: no-restricted-syntax, K1
  return REGISTRY;
}
