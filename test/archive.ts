import { env } from 'cloudflare:workers';

/**
 * Test-only K1 exception (like `test/setup.ts`): the store has no archive path
 * reachable before something exists to archive, and P4 owns the git sync write,
 * so the archived and `repo` halves of the visibility rules are staged here with
 * the one statement each real path will run.
 */
export async function archive(path: string): Promise<void> {
  await env.DB.prepare(`UPDATE pages SET status = 'archived' WHERE path = ?`).bind(path).run();
}

/** Stage a page as synced from git (P4 writes this in the cron reconcile). */
export async function asRepo(path: string): Promise<void> {
  await env.DB.prepare(`UPDATE pages SET source = 'repo', origin_repo = 'acme/docs' WHERE path = ?`).bind(path).run();
}

/**
 * Stage a revision level no store write can produce (every write checks the
 * install's ladder): G1's fail-closed case needs a level above `TOP_LEVEL`.
 */
export async function setRevisionLevel(path: string, level: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE revisions SET level = ? WHERE page_id = (SELECT id FROM pages WHERE path = ?)`,
  )
    .bind(level, path)
    .run();
}

/**
 * K12: make every audit INSERT abort, so a test can prove a read is refused
 * when its audit row cannot be written (`auditTopRead` awaits inline).
 */
export async function failAuditInserts(failing: boolean): Promise<void> {
  await env.DB.prepare(
    failing
      ? `CREATE TRIGGER test_fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'test audit failure'); END;`
      : `DROP TRIGGER IF EXISTS test_fail_audit`,
  ).run();
}
