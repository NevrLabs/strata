import { env } from 'cloudflare:workers';
import type { D1Migration } from '@cloudflare/vitest-plugin';

/**
 * Test-only K1 exception (like `test/archive.ts`): the cron has no operator
 * route for `sync_sources` yet, so tests stage and read the one row the
 * reconcile needs with these two statements. No test reads or writes pages
 * outside `src/store/`.
 */
export interface SourceRow {
  id: number;
  project_id: number;
  repo: string;
  branch: string;
  glob: string;
  path_prefix: string;
  last_applied_sha: string | null;
  cursor: string | null;
  /** §6 (R2-P4 N3): the fairness sequence; a source that ran goes to the back. */
  last_run_seq: number;
}

export async function seedSyncSource(input: {
  repo: string;
  branch?: string;
  glob?: string;
  path_prefix?: string;
  project_id?: number;
}): Promise<number> {
  const result = await env.DB.prepare(
    `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(
      input.project_id ?? 1,
      input.repo,
      input.branch ?? 'main',
      input.glob ?? '**/*.md',
      input.path_prefix ?? '',
    )
    .run();
  return result.meta.last_row_id as number;
}

export async function readSyncSource(id: number): Promise<SourceRow | null> {
  const row = await env.DB.prepare(`SELECT * FROM sync_sources WHERE id = ?`)
    .bind(id)
    .first<Omit<SourceRow, 'project_id'> & { project_id?: number }>();
  return row ? { ...row, project_id: row.project_id ?? 1 } : null;
}

/**
 * N3: remove a seeded source with its pages, so a test that lists every source
 * (the tick) sees its own alone — the Bun preload shares one database per file.
 */
export async function removeSyncSource(id: number): Promise<void> {
  await env.DB.prepare(`DELETE FROM pages WHERE sync_source_id = ?`).bind(id).run();
  await env.DB.prepare(`DELETE FROM sync_sources WHERE id = ?`).bind(id).run();
}

/**
 * Test-only (R-P7 m8): re-run one migration's statements over the populated
 * test database, as D1 applies it, in one batch. CI only ever applies 0008 to
 * an empty database, where its table rebuild touches no row. The indexes it
 * creates are dropped first so it can run again. Returns the rows of
 * `PRAGMA foreign_key_check`, which must be empty afterwards.
 */
export async function replayMigration(fileName: string): Promise<{ id: number }[]> {
  const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
  const migration = migrations.find((candidate) => candidate.name.endsWith(fileName));
  if (migration === undefined) throw new Error(`no migration named ${fileName}`);
  for (const index of ['sync_sources_pull', 'sync_sources_push_token', 'sync_sources_push_live']) {
    await env.DB.prepare(`DROP INDEX IF EXISTS ${index}`).run();
  }
  await env.DB.batch(migration.queries.map((sql) => env.DB.prepare(sql)));
  const { results } = await env.DB.prepare(`PRAGMA foreign_key_check`).all<{ id: number }>();
  return results;
}
