// @ts-nocheck
// K12 negative fixture (design v0.8 §4.3, R1): a code path deleting from
// registry_audit. The guard's AUDIT_WRITE must still report this line.
export async function violation(db: { prepare(sql: string): { run(): Promise<unknown> } }) {
  await db.prepare('DELETE FROM registry_audit').run(); // expect: K12
}
