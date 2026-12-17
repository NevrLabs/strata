// @ts-nocheck
// Positive control: the intended Bun adapter path may import bun:sqlite.
import { Database } from 'bun:sqlite'; // expect: none
export const open = (): Database => new Database(':memory:');
