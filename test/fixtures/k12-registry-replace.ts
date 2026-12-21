// @ts-nocheck
// K12 negative fixture (design v0.8 §4.3): a multi-line INSERT OR REPLACE
// into registry_audit; the guard matches over the whole text and reports the
// line where the statement starts.
export async function violation(db: { prepare(sql: string): { run(): Promise<unknown> } }) {
  await db.prepare(
    'INSERT OR REPLACE INTO registry_audit (id) VALUES (1)', // expect: K12
  ).run();
}
