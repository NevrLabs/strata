// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): only src/control/ and test/bun/
// may import the Bun registry opener.
import { openBunRegistry } from '../../src/store/registry/bun-registry'; // expect: no-restricted-imports
export const open = openBunRegistry;
