// @ts-nocheck
// K1 negative fixture (F14): a store-relative import of the Bun registry opener
// (`src/store/x.ts` would write it this way).
import { openBunRegistry } from './registry/bun-registry'; // expect: no-restricted-imports
export const open = openBunRegistry;
