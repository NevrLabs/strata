import { env } from 'cloudflare:workers';

/**
 * Test-only K1 exception (like `test/archive.ts`): the cron has no operator
 * route for `sync_sources` yet, so tests stage and read the one row the
 * reconcile needs with these two statements. No test reads or writes pages
 * outside `src/store/`.
 */
export interface SourceRow {
  id: number;
  repo: string;
  branch: string;
  glob: string;
  path_prefix: string;
  last_applied_sha: string | null;
  cursor: string | null;
}

export async function seedSyncSource(input: {
  repo: string;
  branch?: string;
  glob?: string;
  path_prefix?: string;
}): Promise<number> {
  const result = await env.DB.prepare(
    `INSERT INTO sync_sources (repo, branch, glob, path_prefix) VALUES (?, ?, ?, ?)`,
  )
    .bind(input.repo, input.branch ?? 'main', input.glob ?? '**/*.md', input.path_prefix ?? '')
    .run();
  return result.meta.last_row_id as number;
}

export async function readSyncSource(id: number): Promise<SourceRow | null> {
  return env.DB.prepare(
    `SELECT id, repo, branch, glob, path_prefix, last_applied_sha, cursor FROM sync_sources WHERE id = ?`,
  )
    .bind(id)
    .first<SourceRow>();
}
