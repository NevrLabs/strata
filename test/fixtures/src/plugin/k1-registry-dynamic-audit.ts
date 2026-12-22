// @ts-nocheck
// K1 negative fixture (F14): a dynamic import of the registry's audit builder.
export const load = () => import('../../src/store/registry/audit'); // expect: no-restricted-syntax
