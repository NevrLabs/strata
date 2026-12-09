import { env } from 'cloudflare:workers'; // expect: no-restricted-imports

// K1 fixture for a non-TypeScript extension: the rules must cover `.mjs` too.
export const rows = () => env.DB.prepare('select 1'); // expect: no-restricted-syntax
