// @ts-nocheck
// K1 negative fixture (G2c): the registry store's allowlist keeps the dynamic
// import refusal — a computed specifier is refused even where env.REGISTRY is
// allowed and D1 syntax is off.
export const load = () => import('./registry/db'); // expect: no-restricted-syntax
