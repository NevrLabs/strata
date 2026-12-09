import { env } from 'cloudflare:workers';

import { canWrite } from './pages';
import { canonicalPath } from './paths';
import { getRevision } from './revisions';
import type { Reader } from './types';

/** §4: a body over 1 MB is rejected, never truncated (the schema CHECK counts bytes). */
export const MAX_BODY = 1048576;

/** A write that cannot proceed, carrying the status the route answers with. */
export class WriteError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    /** The 409 body: the current head, so the client can be shown a diff. */
    readonly head?: Head,
  ) {
    super(message);
  }
}

export interface Head {
  revision_id: number;
  title: string;
  level: number;
  body_md: string;
}

/** The write-side view of a page: the head revision is what the editor edits. */
export interface EditTarget {
  id: number;
  path: string;
  status: 'draft' | 'published' | 'archived';
  source: 'web' | 'repo';
  head_revision_id: number | null;
  published_revision_id: number | null;
  title: string;
  order: number;
  level: number | null;
  description: string | null;
  body_md: string | null;
}

// The editor edits the head revision, so its title wins over `pages.title`
// (which only caches a published title, §4).
const TARGET_COLUMNS = `p.id, p.path, p.status, p.source, p.head_revision_id, p.published_revision_id,
  p."order", r.level, r.description, r.body_md, COALESCE(r.title, p.title) AS title`;

/**
 * The raw row, unfiltered. Every caller below gates it with `canWrite` and the
 * §2 head-level rule (`visible`), and answers the K2 404 when it is filtered
 * out; keep this helper unexported so no route can read around the gate.
 */
const readTarget = async (path: string): Promise<EditTarget | null> =>
  (await env.DB.prepare(
    `SELECT ${TARGET_COLUMNS} FROM pages p LEFT JOIN revisions r ON r.id = p.head_revision_id WHERE p.path = ?`,
  )
    .bind(path)
    .first<EditTarget>()) ?? null;

/**
 * §2 for the write side: writers only, and only while the head revision is at
 * or below their clearance. Archived pages join nothing, for anyone.
 */
const visible = (reader: Reader, target: EditTarget | null): EditTarget | null => {
  if (!target || !canWrite(reader) || target.status === 'archived') return null;
  if (target.level !== null && target.level > reader.clearance) return null;
  return target;
};

/**
 * The editor's page. A page that does not exist and a page this reader may not
 * see are both `null`, which is what K2 wants: the editor then opens empty for
 * that path, and saving a hidden path answers 404.
 */
export async function editorTarget(reader: Reader, path: string): Promise<EditTarget | null> {
  const canonical = canonicalPath(path);
  if (canonical === '') return null;
  return visible(reader, await readTarget(canonical));
}

const conflict = (target: EditTarget): WriteError =>
  target.level === null || target.head_revision_id === null || target.body_md === null
    ? new WriteError(409, 'someone else wrote this page first')
    : new WriteError(409, 'someone else wrote this page first', {
        revision_id: target.head_revision_id,
        title: target.title,
        level: target.level,
        body_md: target.body_md,
      });

export interface SaveInput {
  path: string;
  title: string;
  level: number;
  order: number;
  description: string;
  body_md: string;
  /** The head revision the client edited; `null` for a new page (§6). */
  base_revision_id: number | null;
}

export interface Saved {
  page_id: number;
  revision_id: number;
  created: boolean;
}

/**
 * §6 save: one D1 `batch()`, so the revision, its audit row and the head move
 * together or not at all.
 *
 * The compare-and-swap is folded into the revision INSERT's `WHERE`: the row is
 * only written when the page's head still is the client's base (§6's
 * `head_revision_id IS ?`), so a lost update writes nothing and needs no
 * rollback. `UNIQUE (page_id, base_revision_id)` is the second line of defence.
 * A level change is the same write under §6's classification rules, and is
 * audited with both levels.
 */
export async function saveRevision(reader: Reader, input: SaveInput): Promise<Saved> {
  if (!canWrite(reader)) throw new WriteError(403, 'saving needs page:write');

  const path = canonicalPath(input.path);
  if (path === '' || path !== input.path) throw new WriteError(400, 'bad path');

  const title = input.title.trim();
  if (title === '') throw new WriteError(400, 'title is required');
  if (title.length > 300) throw new WriteError(400, 'title is too long');

  // §6: the revision's level must be within the writer's clearance.
  if (!Number.isInteger(input.level) || input.level < 1 || input.level > reader.clearance) {
    throw new WriteError(403, `level must be 1..${reader.clearance}`);
  }
  // The schema CHECK counts bytes, so count bytes here too.
  if (typeof input.body_md !== 'string' || new TextEncoder().encode(input.body_md).length > MAX_BODY) {
    throw new WriteError(400, 'body over 1 MB or not text');
  }
  const base = input.base_revision_id;
  if (base !== null && (!Number.isInteger(base) || base < 1)) throw new WriteError(400, 'bad base revision');

  const row = await readTarget(path);
  const target = visible(reader, row);
  // A path that exists but is hidden (archived, or above clearance) is a miss (K2).
  if (!target && row) throw new WriteError(404, 'not found');
  if (target?.source === 'repo') throw new WriteError(409, 'this page is synced from git and read-only in Strata');

  const levelChange = target !== null && target.level !== input.level;
  if (levelChange) {
    // §6: a level change needs page:classify and clearance for both sides.
    if (!reader.perms.includes('page:classify')) throw new WriteError(403, 'a level change needs page:classify');
    if (Math.max(target.level ?? 1, input.level) > reader.clearance) {
      throw new WriteError(403, 'a level change needs clearance for both levels');
    }
  }

  const order = Number.isInteger(input.order) ? input.order : (target?.order ?? 0);
  const result = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (path, title, "order", status, source) VALUES (?, '', ?, 'draft', 'web')
       ON CONFLICT (path) DO NOTHING`,
    ).bind(path, order),
    // The CAS: only a client whose base is still the head gets a new revision.
    env.DB.prepare(
      `INSERT INTO revisions (page_id, base_revision_id, body_md, title, level, description, author_sub, author_name)
       SELECT p.id, p.head_revision_id, ?, ?, ?, ?, ?, ? FROM pages p
       WHERE p.path = ? AND p.head_revision_id IS ? AND p.status <> 'archived'`,
    ).bind(
      input.body_md,
      title,
      input.level,
      input.description,
      reader.sub ?? 'anonymous',
      reader.kind === 'agent' ? 'Agent' : 'Editor',
      path,
      base,
    ),
    // K12, in the same transaction: `changes()` is the INSERT above, so a failed
    // CAS leaves no audit row, and `r.level` is still the old head's level.
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, ?, p.id, last_insert_rowid(), r.level, ?, ?
       FROM pages p LEFT JOIN revisions r ON r.id = p.head_revision_id
       WHERE p.path = ? AND changes() = 1`,
    ).bind(
      reader.sub ?? 'anonymous',
      levelChange ? 'classify' : 'save',
      input.level,
      JSON.stringify({ path }),
      path,
    ),
    env.DB.prepare(
      `UPDATE pages SET head_revision_id = last_insert_rowid(), "order" = ?, updated_at = datetime('now')
       WHERE path = ? AND head_revision_id IS ? AND status <> 'archived'`,
    ).bind(order, path, base),
  ]);

  if (result[3].meta.changes !== 1) {
    const latest = await readTarget(path);
    const fresh = visible(reader, latest);
    if (!fresh) throw new WriteError(404, 'not found');
    throw conflict(fresh);
  }

  const revisionId = result[1].meta.last_row_id;
  const saved = await readTarget(path);
  return { page_id: saved?.id ?? 0, revision_id: revisionId, created: result[0].meta.changes === 1 };
}

export interface PublishInput {
  path: string;
  revision_id: number;
  /** The published revision the client saw; `null` when never published. */
  base_published_revision_id: number | null;
}

/**
 * §6 publish: the same compare-and-swap as save, on `published_revision_id`,
 * and `pages.title` is written in the same batch (§4: it caches the published
 * title, so the sidebar needs no join).
 */
export async function publishRevision(
  reader: Reader,
  input: PublishInput,
): Promise<{ page_id: number; revision_id: number }> {
  if (!canWrite(reader)) throw new WriteError(403, 'publishing needs page:write');

  const path = canonicalPath(input.path);
  const target = visible(reader, path === '' ? null : await readTarget(path));
  if (!target) throw new WriteError(404, 'not found');
  if (target.source === 'repo') throw new WriteError(409, 'this page is synced from git and read-only in Strata');

  // §2 filters a revision above this reader's clearance, so K2's 404 covers it.
  const revision =
    Number.isInteger(input.revision_id) && input.revision_id > 0 ? await getRevision(reader, input.revision_id) : null;
  if (!revision || revision.page_id !== target.id) throw new WriteError(404, 'not found');

  const base = input.base_published_revision_id;
  if (base !== null && (!Number.isInteger(base) || base < 1)) throw new WriteError(400, 'bad base revision');

  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE pages SET published_revision_id = ?, title = ?, status = 'published', updated_at = datetime('now')
       WHERE id = ? AND published_revision_id IS ? AND status <> 'archived'`,
    ).bind(revision.id, revision.title, target.id, base),
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'publish', ?, ?, (SELECT level FROM revisions WHERE id = ?), ?, ? WHERE changes() = 1`,
    ).bind(
      reader.sub ?? 'anonymous',
      target.id,
      revision.id,
      base,
      revision.level,
      JSON.stringify({ path, title: revision.title }),
    ),
  ]);

  if (result[0].meta.changes !== 1) {
    const fresh = visible(reader, await readTarget(path));
    if (!fresh) throw new WriteError(404, 'not found');
    throw conflict(fresh);
  }

  return { page_id: target.id, revision_id: revision.id };
}

/** §6 archive: audited, invisible to every reader afterwards (§2, K13). */
export async function archivePage(reader: Reader, path: string): Promise<{ page_id: number }> {
  if (!reader.perms.includes('space:manage')) throw new WriteError(403, 'archiving needs space:manage');

  const canonical = canonicalPath(path);
  const target = visible(reader, canonical === '' ? null : await readTarget(canonical));
  if (!target) throw new WriteError(404, 'not found');

  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE pages SET status = 'archived', updated_at = datetime('now') WHERE id = ? AND status <> 'archived'`,
    ).bind(target.id),
    env.DB.prepare(
      `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT ?, 'archive', ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(
      reader.sub ?? 'anonymous',
      target.id,
      target.head_revision_id,
      target.level,
      null,
      JSON.stringify({ path: canonical }),
    ),
  ]);

  if (result[0].meta.changes !== 1) throw new WriteError(409, 'page is already archived');
  return { page_id: target.id };
}
