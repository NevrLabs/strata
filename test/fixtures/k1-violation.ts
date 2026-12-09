import { env } from 'cloudflare:workers'; // expect: no-restricted-imports

// K1 negative fixture. Every line tagged `expect:` must be reported by ESLint
// with that rule, and `scripts/guards.mjs` fails CI if any of them stops being
// reported. This file is excluded from the normal lint run and is never imported.
export async function violations() {
  const db = env.DB; // expect: no-restricted-syntax
  const same = env['DB']; // expect: no-restricted-syntax
  const prepared = db.prepare('select 1'); // expect: no-restricted-syntax
  const batched = db.batch([prepared]); // expect: no-restricted-syntax
  const executed = db.exec('select 1'); // expect: no-restricted-syntax
  const session = db.withSession('first-primary'); // expect: no-restricted-syntax
  const computed = db['prepare']('select 1'); // expect: no-restricted-syntax
  const runtime = await import('cloudflare:workers'); // expect: no-restricted-syntax
  return [same, batched, executed, session, computed, runtime];
}
