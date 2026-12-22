// @ts-nocheck
// K1 negative fixture (F14): a dynamic import of the Bun registry opener.
export const load = () => import('../../src/store/registry/bun-registry'); // expect: no-restricted-syntax
