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
  body: string;
}

/**
 * §6: the ownership predicate every statement of the write batch carries. A
 * page is written only if this source owns it (`source`/`sync_source_id`) and
 * its `origin_blob_sha` is the one the batch's upsert just published, so a page
 * created or taken over while the blobs were being fetched makes the whole
 * batch a no-op instead of overwriting it (K14, F2/F3). Bind: path, source id,
 * blob sha.
 */
const OWNED = `p.path = ? AND p.source = 'repo' AND p.sync_source_id = ? AND p.origin_blob_sha = ?`;

/** The sources the cron reconciles, in a stable order. */
export async function listSyncSources(): Promise<SyncSource[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, repo, branch, glob, path_prefix, last_applied_sha, cursor
     FROM sync_sources ORDER BY id`,
  ).all<SyncSource>();
  return results;
}

/**
 * Every page one source owns. Ownership is per source, not per repo: two
 * sources on one repo (another branch or `path_prefix`) never see, and never
 * archive, each other's pages.
 */
export async function listRepoPages(sourceId: number): Promise<RepoPage[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, path, origin_path, origin_blob_sha, status
     FROM pages WHERE source = 'repo' AND sync_source_id = ? ORDER BY origin_path`,
  )
    .bind(sourceId)
    .all<RepoPage>();
  return results;
}

/**
 * K14: which of `paths` already hold a web page. A synced file landing on one
 * of these is skipped and audited, never overwritten. The fast path only: the
 * write batch carries the same rule, because a web page can appear mid-run.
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
 * one D1 batch. Every statement matches only a page this source owns whose
 * `origin_blob_sha` is the one the upsert above wrote (K14, F2/F3), so a lost
 * race writes nothing: the revision insert changes no row and the caller audits
 * `sync_conflict`. D1 does not carry `last_insert_rowid()` across batch
 * statements, so the audit row names its revision by `max(id)` (#16).
 */
export async function upsertRepoPage(reader: Reader, input: UpsertRepoPage): Promise<'applied' | 'conflict'> {
  const owned = [input.path, input.source.id, input.blobSha] as const;
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (path, status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha)
       VALUES (?, 'published', 'repo', ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET
         origin_repo = excluded.origin_repo,
         origin_path = excluded.origin_path,
         origin_blob_sha = excluded.origin_blob_sha
       WHERE pages.source = 'repo' AND pages.sync_source_id = excluded.sync_source_id`,
    ).bind(input.path, input.source.id, input.source.repo, input.originPath, input.blobSha),
    // base_revision_id = the current head, so history chains across syncs.
    env.DB.prepare(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level, author_sub, author_name)
       SELECT p.id, p.head_revision_id, ?, ?, ?, 'system', 'Strata'
       FROM pages p WHERE ${OWNED}`,
    ).bind(input.body, input.title, input.level, ...owned),
    // K12, in the same transaction.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_import', p.id, (SELECT max(id) FROM revisions WHERE page_id = p.id), r.level, ?, ?
       FROM pages p LEFT JOIN revisions r ON r.id = p.published_revision_id
       WHERE ${OWNED}`,
    ).bind(
      reader.sub ?? 'system',
      input.level,
      JSON.stringify({ repo: input.source.repo, originPath: input.originPath }),
      ...owned,
    ),
    // F12: a repo push that moves a page's level is its own audit row, before the
    // publish update, so `from_level` is the level that was published.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_level_change', p.id, (SELECT max(id) FROM revisions WHERE page_id = p.id), r.level, ?, ?
       FROM pages p LEFT JOIN revisions r ON r.id = p.published_revision_id
       WHERE ${OWNED} AND r.level IS NOT NULL AND r.level <> ?`,
    ).bind(
      reader.sub ?? 'system',
      input.level,
      JSON.stringify({ repo: input.source.repo, originPath: input.originPath }),
      ...owned,
      input.level,
    ),
    env.DB.prepare(
      `UPDATE pages
       SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id),
           title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
       WHERE path = ? AND source = 'repo' AND sync_source_id = ? AND origin_blob_sha = ?`,
    ).bind(input.title, input.order, ...owned),
  ]);
  return results[1].meta.changes === 0 ? 'conflict' : 'applied';
}

/** A file left the tree: its repo page is archived and audited (K12). */
export async function archiveRepoPage(reader: Reader, page: RepoPage, source: SyncSource): Promise<void> {
  // Audit first, under the update's own guard: a page that is already archived,
  // or that this run just re-pointed at another file, gets neither the archive
  // nor an audit row (R2-P4 N1, N2).
  const guard = `id = ? AND source = 'repo' AND sync_source_id = ? AND origin_path = ? AND status <> 'archived'`;
  const bind = [page.id, source.id, page.origin_path] as const;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'sync_archive', id, NULL, NULL, NULL, ? FROM pages WHERE ${guard}`,
    ).bind(reader.sub ?? 'system', JSON.stringify({ repo: source.repo, originPath: page.origin_path }), ...bind),
    env.DB.prepare(`UPDATE pages SET status = 'archived', updated_at = datetime('now') WHERE ${guard}`).bind(...bind),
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
