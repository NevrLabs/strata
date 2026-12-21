// @ts-nocheck
// K12 positive control (F17): an audit append and another table's upsert in
// separate statements are not an audit rewrite. The guard must stay silent on
// the audit line; its `ON CONFLICT` search stops at the literal's end.
export async function append(db: { prepare(sql: string): { run(): Promise<unknown> } }) {
  await db.prepare('INSERT INTO audit (actor_sub, action) VALUES (?, ?)').run(); // expect: none
  await db
    .prepare('INSERT INTO sites (slug) VALUES (?) ON CONFLICT(slug) DO UPDATE SET slug = excluded.slug')
    .run();
}
