// @ts-nocheck
// K12 positive control (F17): an audit append and another table's upsert in
// separate statements are not an audit rewrite. The guard must stay silent on
// the audit line; its `ON CONFLICT` search stops at the literal's end. (No
// `.prepare(` here: `expect: none` also means no K1 lint finding on the line.)
export const auditAppend = 'INSERT INTO audit (actor_sub, action) VALUES (?, ?)'; // expect: none
export const siteUpsert =
  'INSERT INTO sites (slug) VALUES (?) ON CONFLICT(slug) DO UPDATE SET slug = excluded.slug';
