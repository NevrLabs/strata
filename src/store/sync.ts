import { env } from 'cloudflare:workers';

import { randomToken, sha256Hex } from '../auth/cookies';
import { TOP_LEVEL } from '../levels';
import { asAuditRefusal, auditStatement, AuditRefused } from './audit';
import { projectForPath, projectForPrefix, projectOfPathSql } from './projects';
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

/**
 * §6: at most 50 units of work per run, then resume from `cursor`. A unit is a
 * file written, refused (conflict or error audit) or archived, so a run's D1
 * work is bounded as well as its fetches (R2-P4 N4).
 */
export const MAX_SYNC_BATCH = 50;
/**
 * One `env.DB.batch` carries at most this many statements. Even, so a chunk
 * never splits an archive from its audit row (R-P5B M3).
 */
const BATCH_STATEMENTS = 50;
if (BATCH_STATEMENTS % 2 !== 0) throw new Error('BATCH_STATEMENTS must be even');
/** §6 (m12): a body over 1 MB is rejected, never truncated. */
export const MAX_BODY_BYTES = 1048576;

/** One `sync_sources` row (§4). */
export interface SyncSource {
  id: number;
  project_id: number;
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
  project_id: number;
  path: string;
  origin_path: string;
  origin_blob_sha: string | null;
  status: 'draft' | 'published' | 'archived';
}

/** What a synced file becomes. `path` is canonical, `originPath` is the repo path. */
export interface UpsertRepoPage {
  source: SyncOwner;
  /** L10: the project this ingest names, when the caller binds one (push); a different one is refused. */
  projectId?: number;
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
 * page is written only if this source owns it (`source`/`sync_source_id`) in
 * the same project and its `origin_blob_sha` is the one the batch's upsert just
 * published, so a page created or taken over while the blobs were being
 * fetched makes the whole batch a no-op instead of overwriting it (K14,
 * F2/F3). Bind: path, project id, source id, blob sha.
 */
const OWNED = `p.path = ? AND p.project_id = ? AND p.source = 'repo' AND p.sync_source_id = ? AND p.origin_blob_sha = ?`;

/** What a write needs of its source; push and pull sources both qualify. */
export type SyncOwner = Pick<SyncSource, 'id' | 'repo'> & { project_id?: number };

/**
 * The sources the cron reconciles, least recently run first, so a source that
 * ate the budget (R2-P4 N3) goes behind the ones it starved. A push source
 * (P7) has no repo for the cron to read and is never listed here.
 */
export async function listSyncSources(): Promise<SyncSource[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, project_id, repo, branch, glob, path_prefix, last_applied_sha, cursor
     FROM sync_sources WHERE branch IS NOT NULL ORDER BY last_run_seq, id`,
  ).all<SyncSource>();
  return results;
}

/** Send this source to the back of the queue: it has had its turn. */
export async function markSourceRun(id: number, projectId?: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE sync_sources SET last_run_seq = (SELECT max(last_run_seq) FROM sync_sources) + 1
     WHERE id = ? AND project_id = COALESCE(?, project_id)`,
  )
    .bind(id, projectId ?? null)
    .run();
}

/** D1 counts a batch as one query; keep each one small by chunking a run's statements. */
async function batched(statements: readonly D1PreparedStatement[]): Promise<void> {
  for (let index = 0; index < statements.length; index += BATCH_STATEMENTS) {
    await env.DB.batch(statements.slice(index, index + BATCH_STATEMENTS));
  }
}

/**
 * Every page one source owns. Ownership is per source, not per repo: two
 * sources on one repo (another branch or `path_prefix`) never see, and never
 * archive, each other's pages.
 */
export async function listRepoPages(sourceId: number): Promise<RepoPage[]> {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.project_id, p.path, p.origin_path, p.origin_blob_sha, p.status
     FROM pages p
     WHERE p.source = 'repo' AND p.sync_source_id = ? AND p.project_id = ${projectOfPathSql('p')}
     ORDER BY p.origin_path`,
  )
    .bind(sourceId)
    .all<RepoPage>();
  return results;
}

/**
 * K14: which of `paths` already hold a page this source does not own, a web
 * page or another source's. A synced file landing on one of these is refused
 * and audited before its blob is fetched (R2-P4 N5), never overwritten. The
 * fast path only: the write batch carries the same rule, because a page can
 * appear mid-run.
 */
export async function foreignPagePaths(paths: readonly string[], sourceId: number): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const { results } = await env.DB.prepare(
    `SELECT p.path FROM pages p
     WHERE p.path IN (SELECT value FROM json_each(?)) AND p.project_id = ${projectOfPathSql('p')}
       AND (p.source = 'web' OR p.sync_source_id IS NOT ?)`,
  )
    .bind(JSON.stringify(paths), sourceId)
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
  // L10: the project is a function of the path. An ingest that names another
  // project (a push source bound to one) is refused before any statement runs;
  // the caller records the K14-style sync_conflict audit row.
  const project = await projectForPath(input.path);
  if (!project) return 'conflict';
  if (input.projectId !== undefined && input.projectId !== project.id) return 'conflict';
  const projectId = project.id;
  const owned = [input.path, projectId, input.source.id, input.blobSha] as const;
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO pages (project_id, path, status, source, sync_source_id, origin_repo, origin_path, origin_blob_sha)
         VALUES (?, ?, 'published', 'repo', ?, ?, ?, ?)
         ON CONFLICT (project_id, path) DO UPDATE SET
           origin_repo = excluded.origin_repo,
           origin_path = excluded.origin_path,
           origin_blob_sha = excluded.origin_blob_sha
         WHERE pages.source = 'repo' AND pages.sync_source_id = excluded.sync_source_id`,
      ).bind(projectId, input.path, input.source.id, input.source.repo, input.originPath, input.blobSha),
      // base_revision_id = the current head, so history chains across syncs.
      env.DB.prepare(
        `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
         SELECT p.project_id, p.id, p.head_revision_id, ?, ?, ?, 'system', 'Strata'
         FROM pages p WHERE ${OWNED}`,
      ).bind(input.body, input.title, input.level, ...owned),
      // K12, in the same transaction.
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, 'sync_import', p.id, (
           SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id
         ), r.level, ?, ?
         FROM pages p
         LEFT JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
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
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, 'sync_level_change', p.id, (
           SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id
         ), r.level, ?, ?
         FROM pages p
         LEFT JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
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
         SET head_revision_id = (
               SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id
             ),
             published_revision_id = (
               SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id
             ),
             title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
         WHERE path = ? AND project_id = ? AND source = 'repo' AND sync_source_id = ? AND origin_blob_sha = ?`,
      ).bind(input.title, input.order, ...owned),
    ]);
  } catch (error) {
    // The batch carries the write's audit rows (K12): refused rows are reported as such.
    throw await asAuditRefusal(reader, ['sync_import', 'sync_level_change'], error);
  }
  return results[1].meta.changes === 0 ? 'conflict' : 'applied';
}

/**
 * Files left the tree: their repo pages are archived and audited (K12), in
 * batches. Each page's audit goes first, under the update's own guard: a page
 * that is already archived, or that this run just re-pointed at another file,
 * gets neither the archive nor an audit row (R2-P4 N1, N2). The pair stays in
 * one batch (an even chunk size keeps it so).
 */
export async function archiveRepoPages(reader: Reader, pages: readonly RepoPage[], source: SyncOwner): Promise<void> {
  const guard = `id = ? AND project_id = ? AND source = 'repo' AND sync_source_id = ? AND origin_path = ? AND status <> 'archived'`;
  try {
    await batched(
      pages.flatMap((page) => {
        const bind = [page.id, page.project_id, source.id, page.origin_path] as const;
        return [
          env.DB.prepare(
            `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
             SELECT project_id, ?, 'sync_archive', id, NULL, NULL, NULL, ? FROM pages WHERE ${guard}`,
          ).bind(reader.sub ?? 'system', JSON.stringify({ repo: source.repo, originPath: page.origin_path }), ...bind),
          env.DB.prepare(`UPDATE pages SET status = 'archived', updated_at = datetime('now') WHERE ${guard}`).bind(...bind),
        ];
      }),
    );
  } catch (error) {
    throw await asAuditRefusal(reader, ['sync_archive'], error);
  }
}

/** §6: bookkeeping on `sync_sources`. A capped run resumes; a finished one advances. */
export async function saveCursor(id: number, cursor: string, projectId?: number): Promise<void> {
  await env.DB.prepare(`UPDATE sync_sources SET cursor = ? WHERE id = ? AND project_id = COALESCE(?, project_id)`)
    .bind(cursor, id, projectId ?? null)
    .run();
}

export async function completeSource(id: number, lastAppliedSha: string, projectId?: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE sync_sources SET last_applied_sha = ?, cursor = NULL WHERE id = ? AND project_id = COALESCE(?, project_id)`,
  )
    .bind(lastAppliedSha, id, projectId ?? null)
    .run();
}

/**
 * A refusal the run records: K14 (a synced file collided with a page this
 * source does not own) or §6 (a file that cannot be synced is audited, not
 * half-written).
 *
 * A refusal names a page only through `path` (its page path) or `originPath`
 * (its file). `listAudit` reads exactly these two keys to keep a refusal about
 * a page above the reader's clearance out of their log (K2), so a new key that
 * names a page has to be added there too (R2-P8 m1).
 */
export type SyncAuditRow =
  | { action: 'sync_conflict'; path: string; originPath: string }
  | { action: 'sync_error'; originPath: string; reason: string };

/** A run's refusals, in batches of at most 50 statements. */
export async function auditSyncRows(reader: Reader, source: SyncOwner, rows: readonly SyncAuditRow[]): Promise<void> {
  try {
    await batched(
      rows.map(({ action, ...detail }) =>
        auditStatement(reader, {
          action,
          projectId: source.project_id ?? null,
          detail: { repo: source.repo, ...detail },
        }),
      ),
    );
  } catch (error) {
    // Every statement here is an audit insert, so any failure is a refused one.
    throw new AuditRefused(error);
  }
}

/** One push source (P7), as the operator routes see it: no hash, no branch. */
export interface PushSource {
  id: number;
  /** The operator's label; for a pull source this column is the repo. */
  name: string;
  glob: string;
  path_prefix: string;
  /** True once the token is revoked. The source's pages remain. */
  revoked: boolean;
  /** The operator allowed an empty tree: an empty push archives every page of the source (R-P7 M4). */
  allow_empty: boolean;
}

/** A push source as the push route sees it. */
export interface PushOwner extends SyncOwner {
  glob: string;
  path_prefix: string;
  allow_empty: number;
}

/** A second live source with the same name and prefix (R-P7 m2), or a prefix
 * that names no project / would capture pages of another one (R1 fix 4). */
export class PushSourceConflict extends Error {
  constructor(message = 'a live source with this name and path_prefix exists; revoke it first') {
    super(message);
  }
}

/**
 * Push sync (P7): create a source and its token. The token is 32 random bytes,
 * base64url, and only its SHA-256 hex is stored — it is returned once, here.
 *
 * One live source per name and prefix (a unique index enforces it): a second
 * one while the first is live is a conflict. A revoked one is re-keyed instead
 * of inserted (R-P7 M3), so a rotated token keeps its pages: pages belong to
 * the source id, and a new row would make all of them foreign (K14). The write
 * and its audit row commit together (K12), so a token is never minted unaudited.
 * On a rotation, a `glob` or `allow_empty` the call leaves out keeps its stored
 * value (R2-P7 N6).
 */
export async function createPushSource(
  reader: Reader,
  input: { name: string; glob?: string; path_prefix?: string; allow_empty?: boolean },
): Promise<{ id: number; token: string; rotated: boolean }> {
  const token = randomToken();
  const hash = await sha256Hex(token);
  const pathPrefix = input.path_prefix ?? '';
  const glob = input.glob ?? null;
  const allowEmpty = input.allow_empty === undefined ? null : input.allow_empty ? 1 : 0;
  // R1 fix 4 (ASSUMPTION, L3): the source's project is authoritative in the
  // store, so both guards live here: a non-empty prefix that names no project
  // would land pages in root beneath a namespace the projection may later add;
  // and a prefix matching pages another project owns would capture them.
  const clean = pathPrefix.replace(/^\/+/, '').replace(/\/+$/, '');
  const project = await projectForPrefix(pathPrefix);
  if (!project) {
    throw new PushSourceConflict(
      `push source path_prefix ${JSON.stringify(pathPrefix)} names a project that does not exist`,
    );
  }
  const projectId = project.id;
  if (clean !== '') {
    const exact = `/${clean}`;
    const prefix = `/${clean}/`;
    const captured = await env.DB.prepare(
      `SELECT count(*) AS n FROM pages p
       WHERE (p.path = ? OR substr(p.path, 1, ?) = ?) AND p.project_id <> ?`,
    )
      .bind(exact, prefix.length, prefix, projectId)
      .first<{ n: number }>();
    if ((captured?.n ?? 0) > 0) {
      throw new PushSourceConflict(
        `push source path_prefix ${JSON.stringify(pathPrefix)} would capture ${captured?.n ?? 0} page(s) of another project`,
      );
    }
  }

  const live = await env.DB.prepare(
    `SELECT id FROM sync_sources WHERE project_id = ? AND branch IS NULL AND repo = ? AND path_prefix = ? AND push_token_hash IS NOT NULL`,
  )
    .bind(projectId, input.name, pathPrefix)
    .first();
  if (live !== null) throw new PushSourceConflict();

  const revoked = await env.DB.prepare(
    `SELECT id FROM sync_sources WHERE project_id = ? AND branch IS NULL AND repo = ? AND path_prefix = ? AND push_token_hash IS NULL
     ORDER BY id DESC LIMIT 1`,
  )
    .bind(projectId, input.name, pathPrefix)
    .first<{ id: number }>();
  const actor = reader.sub ?? 'operator';

  let written: D1Result;
  try {
    // `push_token_hash IS NULL` on the update: a live source is never re-keyed silently.
    // The rotate's audit row goes first, under the same guard as its update, so a
    // rotate that matches nothing records nothing either (R2-P7 N3).
    const results =
      revoked === null
        ? await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO sync_sources (project_id, repo, branch, glob, path_prefix, push_token_hash, allow_empty)
               VALUES (?, ?, NULL, COALESCE(?, '**/*.md'), ?, ?, COALESCE(?, 0))`,
            ).bind(projectId, input.name, glob, pathPrefix, hash, allowEmpty),
            auditStatement(reader, {
              action: 'sync_source_create',
              projectId,
              detail: { repo: input.name, path_prefix: pathPrefix },
            }),
          ])
        : await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
               SELECT project_id, ?, 'sync_source_rotate', NULL, NULL, NULL, NULL, ?
               FROM sync_sources WHERE id = ? AND project_id = ? AND branch IS NULL AND push_token_hash IS NULL`,
            ).bind(
              actor,
              JSON.stringify({ repo: input.name, id: revoked.id, path_prefix: pathPrefix }),
              revoked.id,
              projectId,
            ),
            env.DB.prepare(
              `UPDATE sync_sources
               SET push_token_hash = ?, glob = COALESCE(?, glob), allow_empty = COALESCE(?, allow_empty)
               WHERE id = ? AND project_id = ? AND branch IS NULL AND push_token_hash IS NULL`,
            ).bind(hash, glob, allowEmpty, revoked.id, projectId),
          ]);
    // The statement that wrote the source: the insert, or the rotate's update (its audit row is first).
    written = results[revoked === null ? 0 : 1];
  } catch (error) {
    // Two creates raced past the check above: the unique index kept one.
    if (revoked === null && error instanceof Error && /UNIQUE constraint/.test(error.message)) {
      throw new PushSourceConflict();
    }
    throw error;
  }
  // A rotate that raced another create stored nothing: this token was never the source's.
  if (revoked !== null && (written.meta.changes ?? 0) === 0) throw new PushSourceConflict();
  return { id: revoked?.id ?? (written.meta.last_row_id as number), token, rotated: revoked !== null };
}

/** The operator's list: push sources only, never a hash. */
export async function listPushSources(): Promise<PushSource[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, repo, glob, path_prefix, allow_empty, push_token_hash IS NULL AS revoked
     FROM sync_sources WHERE branch IS NULL ORDER BY id`,
  ).all<{ id: number; repo: string; glob: string; path_prefix: string; allow_empty: number; revoked: number }>();
  return results.map(({ id, repo, glob, path_prefix, allow_empty, revoked }) => ({
    id,
    name: repo,
    glob,
    path_prefix,
    allow_empty: allow_empty !== 0,
    revoked: revoked !== 0,
  }));
}

/**
 * Revoke the token: the hash goes to NULL and the pages stay. Audited (K12).
 * False when there is no token to revoke: unknown id, a pull source, or revoked already.
 */
export async function revokePushSource(reader: Reader, id: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT repo, project_id FROM sync_sources WHERE id = ? AND branch IS NULL AND push_token_hash IS NOT NULL`,
  )
    .bind(id)
    .first<{ repo: string; project_id: number }>();
  if (row === null) return false;
  // The audit row goes first, under the update's own guard: a revoke that
  // matches nothing (another revoke got there first) records nothing (R2-P7 N3).
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT project_id, ?, 'sync_source_revoke', NULL, NULL, NULL, NULL, ?
       FROM sync_sources WHERE id = ? AND project_id = ? AND branch IS NULL AND push_token_hash IS NOT NULL`,
    ).bind(reader.sub ?? 'operator', JSON.stringify({ id, repo: row.repo }), id, row.project_id),
    env.DB.prepare(
      `UPDATE sync_sources SET push_token_hash = NULL
       WHERE id = ? AND project_id = ? AND branch IS NULL AND push_token_hash IS NOT NULL`,
    ).bind(id, row.project_id),
  ]);
  return true;
}

/**
 * The push source a Bearer token names, or null. Lookup is by the stored hash,
 * so the plaintext token never sits in a query and a read database leaks no
 * tokens (the same trade as the session-id hash, §4).
 */
export async function pushSourceByToken(token: string): Promise<PushOwner | null> {
  return env.DB.prepare(
    `SELECT id, project_id, repo, glob, path_prefix, allow_empty FROM sync_sources WHERE push_token_hash = ? ORDER BY id LIMIT 1`,
  )
    .bind(await sha256Hex(token))
    .first<PushOwner>();
}
