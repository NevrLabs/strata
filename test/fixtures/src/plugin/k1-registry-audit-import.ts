// @ts-nocheck
// K1 negative fixture (design v0.8 L14, R1): a route importing the registry's
// audit statement builder directly.
import { registryAudit } from '../../src/store/registry/audit'; // expect: no-restricted-imports
export const build = registryAudit;
