import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';
import { audit } from './audit';
import type { Reader } from './types';

/**
 * The reader that owns cron-only work (git sync in, P4). It sits at the top
 * level so it may write a synced page at any classification, and carries the
 * permissions every system write path checks.
 */
export const systemReader: Reader = {
  kind: 'system',
  sub: 'system',
  clearance: TOP_LEVEL,
  perms: ['page:write', 'page:classify', 'space:manage'],
};

/** §6: at most 50 changed files per run, then resume from `cursor`. */
export const MAX_SYNC_BATCH = 50;
/** §6 (m12): a body over 1 MB is rejected, never truncated. */
export const MAX_BODY_BYTES = 1048576;

/** One `sync_sources` row (§4). */
export interface SyncSource {
  id: number;
  repo: string;
  branch: string;
  glob: string;
  path_prefix: string;
  last_applied_sha: string | null;
  cursor: string | null;
}

/** A `source = 'repo'` page, the shape change detection and archiving need. */
export interface RepoPage {
  id: number;
  path: string;
  origin_path: string;
  origin_blob_sha: string | null;
  status: 'draft' | 'published' | 'archived';
  sync_source_id: number;
}

/** What a synced file becomes. `path` is canonical, `originPath` is the repo path. */
export interface UpsertRepoPage {
  source: SyncSource;
  path: string;
  originPath: string;
  blobSha: string;
  title: string;
  level: number;
  order: number;
  body: string;
}

/** The sources the cron reconciles, in a stable order. */
export async function listSyncSources(): Promise<SyncSource[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, repo, branch, glob, path_prefix, last_applied_sha, cursor
     FROM sync_sources ORDER BY id`,
  ).all<SyncSource>();
  return results;
}

/** Every repo page this source owns (F3: pages belong to a source, not a repo). */
export async function listSourcePages(syncSourceId: number): Promise<RepoPage[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, path, origin_path, origin_blob_sha, status, sync_source_id
     FROM pages WHERE source = 'repo' AND sync_source_id = ?`,
  )
    .bind(syncSourceId)
    .all<RepoPage>();
  return results;
}

/**
 * K14: which of `paths` already hold a web page. A synced file landing on one
 * of these is skipped and audited, never overwritten.
 */
export async function webPagePaths(paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const { results } = await env.DB.prepare(
    `SELECT path FROM pages WHERE source = 'web' AND path IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify(paths))
    .all<{ path: string }>();
  return new Set(results.map((row) => row.path));
}

/**
 * One synced file → a new revision that becomes the page's published head, in
 * one D1 batch. K14 and page ownership (F2/F3) are enforced *inside* the
 * statements: a web page or another source's page that appears between the
 * caller's pre-check and this write never matches the guard, every statement
 * changes 0 rows, and the caller audits the refusal.
 *
 * Returns true when the page and revision were written, false when the guard
 * refused (a web page or another source owns the path).
 */
export async function upsertRepoPage(reader: Reader, input: UpsertRepoPage): Promise<boolean> {
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (path, status, source, origin_repo, origin_path, origin_blob_sha, sync_source_id)
       VALUES (?, 'published', 'repo', ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET
         origin_repo = excluded.origin_repo,
         origin_path = excluded.origin_path,
         origin_blob_sha = excluded.origin_blob_sha
       WHERE pages.source = 'repo' AND pages.sync_source_id = excluded.sync_source_id`,
    ).bind(input.path, input.source.repo, input.originPath, input.blobSha, input.source.id),
    // base_revision_id = the current head, so history chains across syncs.
    env.DB.prepare(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level, author_sub, author_name)
       SELECT p.id, p.head_revision_id, ?, ?, ?, 'system', 'Strata'
       FROM pages p WHERE p.path = ? AND p.source = 'repo' AND p.sync_source_id = ?`,
    ).bind(input.body, input.title, input.level, input.path, input.source.id),
    // K12. D1 does not carry `last_insert_rowid()` across a batch (F1), so the
    // new revision is this page's newest one, read before the publish UPDATE moves it.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_import', p.id,
              (SELECT max(id) FROM revisions WHERE page_id = p.id), r.level, ?, ?
       FROM pages p LEFT JOIN revisions r ON r.id = p.published_revision_id
       WHERE p.path = ? AND p.source = 'repo' AND p.sync_source_id = ?`,
    ).bind(
      reader.sub ?? 'system',
      input.level,
      JSON.stringify({ repo: input.source.repo, originPath: input.originPath }),
      input.path,
      input.source.id,
    ),
    // F12: a sync that changes a page's level gets its own audit row, in the
    // same batch, read from the still-current published revision.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_level_change', p.id,
              (SELECT max(id) FROM revisions WHERE page_id = p.id), r.level, ?, ?
       FROM pages p JOIN revisions r ON r.id = p.published_revision_id
       WHERE p.path = ? AND p.source = 'repo' AND p.sync_source_id = ? AND r.level <> ?`,
    ).bind(
      reader.sub ?? 'system',
      input.level,
      JSON.stringify({ repo: input.source.repo, originPath: input.originPath }),
      input.path,
      input.source.id,
      input.level,
    ),
    env.DB.prepare(
      `UPDATE pages
       SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
       WHERE path = ? AND source = 'repo' AND sync_source_id = ?`,
    ).bind(input.title, input.order, input.path, input.source.id),
  ]);

  return (results[1].meta.changes ?? 0) > 0;
}

/** A file left the tree: its repo page is archived and audited (K12). */
export async function archiveRepoPage(reader: Reader, page: RepoPage, source: SyncSource): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE pages SET status = 'archived', updated_at = datetime('now') WHERE id = ?`).bind(page.id),
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       VALUES (?, 'sync_archive', ?, NULL, NULL, NULL, ?)`,
    ).bind(
      reader.sub ?? 'system',
      page.id,
      JSON.stringify({ repo: source.repo, originPath: page.origin_path }),
    ),
  ]);
}

/** §6: bookkeeping on `sync_sources`. A capped run resumes; a finished one advances. */
export async function saveCursor(id: number, cursor: string): Promise<void> {
  await env.DB.prepare(`UPDATE sync_sources SET cursor = ? WHERE id = ?`).bind(cursor, id).run();
}

export async function completeSource(id: number, lastAppliedSha: string): Promise<void> {
  await env.DB.prepare(`UPDATE sync_sources SET last_applied_sha = ?, cursor = NULL WHERE id = ?`)
    .bind(lastAppliedSha, id)
    .run();
}

/** K14/F3: a synced file collided with a page owned by the web or another source. */
export async function auditSyncConflict(
  reader: Reader,
  source: SyncSource,
  path: string,
  originPath: string,
): Promise<void> {
  await audit(reader, { action: 'sync_conflict', detail: { repo: source.repo, path, originPath } });
}

/** §6: a file that cannot be synced (oversized blob/body, bad level, non-canonical path). */
export async function auditSyncError(
  reader: Reader,
  source: SyncSource,
  originPath: string,
  reason: string,
): Promise<void> {
  await audit(reader, { action: 'sync_error', detail: { repo: source.repo, originPath, reason } });
}
