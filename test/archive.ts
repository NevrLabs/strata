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
 * Test-only raw SQL for fixtures the store has no write path for yet: rows of
 * another project (K2, K9), the site's teaser mode (A5: nothing writes it in
 * N1), the write pause and the maintenance window (K20, L6). Every helper is
 * declared here, never in a test file, so K1 stays enforceable on tests.
 */
export async function exec(sql: string, ...args: unknown[]): Promise<{ changes: number; lastRowId: number }> {
  const result = await env.DB.prepare(sql).bind(...args).run();
  return { changes: result.meta.changes ?? 0, lastRowId: result.meta.last_row_id ?? 0 };
}

export async function firstRow<T>(sql: string, ...args: unknown[]): Promise<T | null> {
  return (await env.DB.prepare(sql).bind(...args).first<T>()) ?? null;
}

export async function allRows<T>(sql: string, ...args: unknown[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...args).all<T>()).results;
}

/** One D1 batch (one transaction) from `{ sql, args }` pairs. */
export async function batchStatements(statements: readonly { sql: string; args?: unknown[] }[]): Promise<void> {
  await env.DB.batch(statements.map(({ sql, args = [] }) => env.DB.prepare(sql).bind(...args)));
}

/** A5: N1 ships no writer of this column; the fixture sets it directly. */
export async function setRestrictedMode(mode: 'hidden' | 'teaser'): Promise<void> {
  await exec('UPDATE site SET restricted_mode = ? WHERE id = 1', mode);
}

/** K20: nothing in N1 sets the write pause; the fixture sets and clears it. */
export async function setPause(buildId: string | null): Promise<void> {
  await exec('UPDATE site SET publishing_build_id = ? WHERE id = 1', buildId);
}

/**
 * L6's "empty maintenance table" fixture: the deletion trigger is dropped,
 * the row deleted, and the trigger recreated, so the row is gone through a
 * path the trigger permits (by hand, in the test database).
 */
export async function emptyMaintenance(): Promise<void> {
  await exec('DROP TRIGGER IF EXISTS maintenance_no_delete');
  await exec('DELETE FROM maintenance');
  await exec(
    `CREATE TRIGGER maintenance_no_delete BEFORE DELETE ON maintenance BEGIN SELECT RAISE(ABORT, 'the maintenance row is permanent'); END`,
  );
}

export async function restoreMaintenance(): Promise<void> {
  await exec('INSERT OR REPLACE INTO maintenance (id, purging) VALUES (1, 0)');
}

/**
 * N3 (L6): audit rows older than a retention window. `audit_no_update` refuses any update, so
 * the trigger is dropped, the rows dated, and the trigger recreated — by hand, in the test
 * database, as `emptyMaintenance` does.
 */
export async function ageAuditRows(action: string, at: string): Promise<void> {
  await exec('DROP TRIGGER IF EXISTS audit_no_update');
  try {
    await exec('UPDATE audit SET at = ? WHERE action = ?', at, action);
  } finally {
    await exec(`CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END`);
  }
}

/**
 * For a store that checks, then batches: the next batch first runs `land` — the
 * write that races the check — and then fails with `message`, as the database
 * refuses it. Returns the restore function; call it in a `finally`.
 */
export function failNextBatchAfter(land: () => Promise<unknown>, message: string): () => void {
  const db = env.DB as { batch: (...args: unknown[]) => Promise<unknown> };
  const original = db.batch.bind(db);
  db.batch = async (..._args: unknown[]) => {
    db.batch = original;
    await land();
    throw new Error(message);
  };
  return () => {
    db.batch = original;
  };
}

/**
 * For a store that checks, then batches: the next batch first runs `land` — the
 * write that races the check — and then runs the batch itself, so the race is
 * resolved by the store's own guard rather than by a thrown fixture error.
 */
export function beforeNextBatch(land: () => Promise<unknown>): () => void {
  const db = env.DB as { batch: (...args: unknown[]) => Promise<unknown> };
  const original = db.batch.bind(db);
  const restore = (): void => {
    db.batch = original;
  };
  db.batch = async (...args: unknown[]) => {
    restore();
    await land();
    return original(...args);
  };
  return restore;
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
