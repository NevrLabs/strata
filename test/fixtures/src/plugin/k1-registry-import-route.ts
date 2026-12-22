// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): a route importing the registry's
// raw database accessor instead of the store barrel.
import { registryDb } from '../../src/store/registry/db'; // expect: no-restricted-imports
export const db = registryDb;
