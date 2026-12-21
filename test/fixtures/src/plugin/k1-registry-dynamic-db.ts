// @ts-nocheck
// K1 negative fixture (F14): `no-restricted-imports` reads no `ImportExpression`,
// so a dynamic import of the registry's raw database accessor is caught by the
// `no-restricted-syntax` selector instead.
export const load = () => import('../../src/store/registry/db'); // expect: no-restricted-syntax
