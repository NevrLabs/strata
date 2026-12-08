import { env } from 'cloudflare:workers';

// K1 negative fixture. Every statement below must be reported by ESLint, and
// `scripts/guards.mjs` fails CI if any of them stops failing. This file is
// excluded from the normal lint run and is never imported.
export async function violations() {
  const db = env.DB;
  const same = env['DB'];
  const prepared = db.prepare('select 1');
  const batched = db.batch([prepared]);
  const executed = db.exec('select 1');
  const session = db.withSession('first-primary');
  return [same, batched, executed, session];
}
