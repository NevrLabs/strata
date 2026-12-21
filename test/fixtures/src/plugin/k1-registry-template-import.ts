// @ts-nocheck
// K1 negative fixture (G2a): `no-restricted-imports` reads no ImportExpression
// and a template literal has no `source.value`; every template dynamic import
// is refused, so a computed specifier cannot hide the registry's internals.
export const open = () => import(`./registry/db`); // expect: no-restricted-syntax
