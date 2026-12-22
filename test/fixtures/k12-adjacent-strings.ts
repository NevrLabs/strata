// @ts-nocheck
// K12 positive control (G5): an audit append in one quoted string and another
// table's upsert with ON CONFLICT in the next string of the same array are not
// an audit rewrite. Each literal is scanned on its own.
export const statements = [
  'INSERT INTO registry_audit (actor_sub, action, status) VALUES (?, ?, ?)', // expect: none
  'INSERT INTO sites (slug) VALUES (?) ON CONFLICT(slug) DO UPDATE SET slug = excluded.slug',
];
