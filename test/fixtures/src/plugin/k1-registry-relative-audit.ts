// @ts-nocheck
// K1 negative fixture (F14): a route-relative import of the registry's audit builder.
import { registryAudit } from '../../store/registry/audit.ts'; // expect: no-restricted-imports
export const audit = registryAudit;
