// @ts-nocheck
// K1 fixture: `.js` and double quotes are caught by the lint and the guard.
import { Database } from "bun:sqlite"; // expect: no-restricted-imports, K1
export const open = () => new Database(':memory:');
