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
  description: string;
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

/** Every `repo` page for this repo, whatever its `path_prefix` (the caller scopes it). */
export async function listRepoPages(repo: string): Promise<RepoPage[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, path, origin_path, origin_blob_sha, status
     FROM pages WHERE source = 'repo' AND origin_repo = ?`,
  )
    .bind(repo)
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
 * one D1 batch (K9's compare-and-swap is not needed: the reconcile only calls
 * this when the blob SHA changed). The caller has already skipped web pages
 * (K14) and oversized bodies (§6), so this write is the page/revision/audit
 * triple that a failure must leave behind atomically.
 */
export async function upsertRepoPage(reader: Reader, input: UpsertRepoPage): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (path, status, source, origin_repo, origin_path, origin_blob_sha)
       VALUES (?, 'published', 'repo', ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET
         origin_repo = excluded.origin_repo,
         origin_path = excluded.origin_path,
         origin_blob_sha = excluded.origin_blob_sha`,
    ).bind(input.path, input.source.repo, input.originPath, input.blobSha),
    // base_revision_id = the current head, so history chains across syncs.
    env.DB.prepare(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level, author_sub, author_name)
       SELECT p.id, p.head_revision_id, ?, ?, ?, 'system', 'Strata'
       FROM pages p WHERE p.path = ?`,
    ).bind(input.body, input.title, input.level, input.path),
    // K12, in the same transaction: last_insert_rowid() is still the revision above.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_import', p.id, last_insert_rowid(), r.level, ?, ?
       FROM pages p LEFT JOIN revisions r ON r.id = p.published_revision_id
       WHERE p.path = ?`,
    ).bind(
      reader.sub ?? 'system',
      input.level,
      JSON.stringify({ repo: input.source.repo, originPath: input.originPath }),
      input.path,
    ),
    env.DB.prepare(
      `UPDATE pages
       SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           title = ?, "order" = ?, description = ?, status = 'published', updated_at = datetime('now')
       WHERE path = ?`,
    ).bind(input.title, input.order, input.description, input.path),
  ]);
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

/** K14: a synced file collided with a `source = 'web'` page. It is skipped and audited. */
export async function auditSyncConflict(
  reader: Reader,
  source: SyncSource,
  path: string,
  originPath: string,
): Promise<void> {
  await audit(reader, { action: 'sync_conflict', detail: { repo: source.repo, path, originPath } });
}

/** §6: a file that cannot be synced (oversized body, bad level) is audited, not half-written. */
export async function auditSyncError(
  reader: Reader,
  source: SyncSource,
  originPath: string,
  reason: string,
): Promise<void> {
  await audit(reader, { action: 'sync_error', detail: { repo: source.repo, originPath, reason } });
}
