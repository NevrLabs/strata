// @ts-nocheck
// K1 negative fixture (F14): a route-relative import of the registry's raw
// database accessor — the specifier carries no `src/`, so a pattern anchored
// on `src/store/registry/db` would miss it.
import { registryDb } from '../../store/registry/db'; // expect: no-restricted-imports
export const db = registryDb;
