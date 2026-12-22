// @ts-nocheck
// K1 positive control (design v0.8 L14, R1): the registry's Bun opener is on
// the Bun allowlist beside src/store/bun-*.ts.
import { Database } from 'bun:sqlite'; // expect: none
export const open = (): Database => new Database(':memory:');
