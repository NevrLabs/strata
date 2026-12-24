import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';
import { canWrite } from './pages';
import { canonicalPath } from './paths';
import { projectForPath, projectOfPathSql } from './projects';
import { getRevision } from './revisions';
import type { Reader } from './types';

/** §4: a body over 1 MB is rejected, never truncated (the schema CHECK counts bytes). */
export const MAX_BODY = 1048576;

/** §6: the editor's one-line description is a label, not a second body. */
export const MAX_DESCRIPTION = 1000;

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
  page_id: number;
  revision_id: number;
  title: string;
  level: number;
  body_md: string;
}

/** The write-side view of a page: the head revision is what the editor edits. */
export interface EditTarget {
  id: number;
  project_id: number;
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
  /** The file a repo sync took the page from; absent for a page written on the web. */
  origin_path?: string | null;
}

// The editor edits the head revision, so its title and order win over the page
// row's (`pages.title`/`"order"` only cache the published ones, §4). A revision
// with no order keeps the page's (N4).
const TARGET_COLUMNS = `p.id, p.project_id, p.path, p.status, p.source, p.origin_path, p.head_revision_id, p.published_revision_id,
  COALESCE(r."order", p."order") AS "order", r.level, r.description, r.body_md, COALESCE(r.title, p.title) AS title`;

/**
 * The raw row, unfiltered. Every caller below gates it with `canWrite` and the
 * §2 head-level rule (`visible`), and answers the K2 404 when it is filtered
 * out; keep this helper unexported so no route can read around the gate. The
 * project is equated on both sides (namespace rule §4.2): a row whose stored
 * project is not the one its path names (L10) is absent.
 */
const readTarget = async (path: string): Promise<EditTarget | null> =>
  (await env.DB.prepare(
    `SELECT ${TARGET_COLUMNS} FROM pages p
     LEFT JOIN revisions r ON r.id = p.head_revision_id AND r.project_id = p.project_id
     WHERE p.path = ? AND p.project_id = ${projectOfPathSql('p')}`,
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
        page_id: target.id,
        revision_id: target.head_revision_id,
        title: target.title,
        level: target.level,
        body_md: target.body_md,
      });

/** §12.9 (M7): the stored author is a kind — never a person, never a session's name. */
export const authorName = (actor: Reader): string => (actor.kind === 'agent' ? 'Agent' : 'Editor');

/** What `admitRevision` decided about one web write of one page. */
export interface Admission {
  /** The page as the writer may see it; `null` when the path does not exist. */
  target: EditTarget | null;
  /** The head revision the checks saw — the one the caller's batch must swap on (F2, K9). */
  base: number | null;
  /** The level the revision lands at. */
  level: number;
  /** Who it lands as: the reader, or the IdP's refreshed answer for a level drop. */
  actor: Reader;
  /** True when the page's level changes: the audit row is a `classify`. */
  levelChange: boolean;
}

/**
 * §6, K2, K9: the rules every web write of one page passes — the editor's save and N3's upload
 * (§6.4) — decided against the one head `readTarget` returns and handed back as `Admission.base`
 * for the caller's own compare-and-swap. A path that exists but is hidden (archived, or above
 * clearance) is a miss (K2); a git-synced page is read-only on the web (F11). The level: a new
 * page's defaults to `min(top, clearance)` and a writer without `page:classify` cannot pick one
 * (§6, F12); an existing page keeps its level when the write names none; a level above the
 * clearance is refused; a drop is re-checked against the IdP against this row right before the
 * write, and any level change needs `page:classify` with clearance for both sides (§6, K9). One
 * copy of the rule: the two callers differ in their statements, never in their admission.
 */
export async function admitRevision(
  reader: Reader,
  path: string,
  /** `base`: the head the caller edited, when it names one; the upload names none. */
  input: { level: number | null; base?: number | null },
  options: SaveOptions = {},
): Promise<Admission> {
  const row = await readTarget(path);
  const target = visible(reader, row);
  if (!target && row) throw new WriteError(404, 'not found');
  if (target?.source === 'repo') throw new WriteError(409, 'this page is synced from git and read-only in Strata');
  // F2/K9: a stale caller is answered with the conflict, before its level is judged against a
  // head it never saw.
  if (input.base !== undefined && input.base !== (target?.head_revision_id ?? null)) {
    if (!target) throw new WriteError(404, 'not found');
    throw conflict(target);
  }

  const fallback = Math.min(TOP_LEVEL, reader.clearance);
  // §6: a new page's level defaults to min(top, the writer's clearance); a writer who cannot
  // classify does not get to choose one at all. An existing page keeps its level when unnamed.
  const level =
    target === null
      ? reader.perms.includes('page:classify') && input.level !== null
        ? input.level
        : fallback
      : (input.level ?? target.level ?? fallback);
  if (level > reader.clearance) throw new WriteError(403, `level must be 1..${reader.clearance}`);

  // §6: a drop is re-checked against the IdP, against this row, right before the write; a refresh
  // that cannot be verified leaves a reader that cannot classify.
  let actor = reader;
  if (target !== null && target.level !== null && level < target.level) {
    if (!options.recheck) throw new WriteError(403, 'a level change needs page:classify');
    actor = await options.recheck();
    if (!canWrite(actor)) throw new WriteError(403, 'saving needs page:write');
  }

  const levelChange = target !== null && target.level !== level;
  if (target !== null && levelChange) {
    // §6: a level change needs page:classify and clearance for both sides.
    if (!actor.perms.includes('page:classify')) throw new WriteError(403, 'a level change needs page:classify');
    if (Math.max(target.level ?? 1, level) > actor.clearance) {
      throw new WriteError(403, 'a level change needs clearance for both levels');
    }
  }
  return { target, base: target?.head_revision_id ?? null, level, actor, levelChange };
}

export interface SaveInput {
  path: string;
  title: string;
  /** `null` on an existing page keeps its level; on a new page it takes the default. */
  level: number | null;
  /** Sidebar position, stored on the revision; it reaches the sidebar on publish (§6, N4). `null` keeps the page's. */
  order: number | null;
  description: string;
  body_md: string;
  /** The head revision the client edited; `null` for a new page (§6). */
  base_revision_id: number | null;
}

export interface SaveOptions {
  /**
   * §6: before a level is lowered, the caller re-checks the reader against the
   * IdP. Without it a drop fails closed.
   */
  recheck?: () => Promise<Reader>;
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
 * Authorisation and the compare-and-swap must see the same head (F2): the
 * client's base has to be the head this function just checked, and the same
 * base is what the batch swaps on. The batch then binds the *client's* base as
 * `base_revision_id`, so `UNIQUE (page_id, base_revision_id)` can catch a
 * second writer. A new page's level defaults to `min(top, clearance)` and a
 * writer without `page:classify` cannot pick one (§6, F12).
 */
export async function saveRevision(reader: Reader, input: SaveInput, options: SaveOptions = {}): Promise<Saved> {
  if (reader.kind === 'agent') throw new WriteError(403, 'agents have read-only access');
  if (!canWrite(reader)) throw new WriteError(403, 'saving needs page:write');

  const path = canonicalPath(input.path);
  if (path === '' || path !== input.path) throw new WriteError(400, 'bad path');

  const title = input.title.trim();
  if (title === '') throw new WriteError(400, 'title is required');
  if (title.length > 300) throw new WriteError(400, 'title is too long');

  const description = input.description.trim();
  if (description.length > MAX_DESCRIPTION) throw new WriteError(400, 'description is too long');

  if (input.level !== null && (!Number.isInteger(input.level) || input.level < 1 || input.level > TOP_LEVEL)) {
    throw new WriteError(400, 'bad level');
  }
  // Sidebar order is a small non-negative integer (R-P5B M5).
  if (input.order !== null && (!Number.isInteger(input.order) || input.order < 0 || input.order > 1_000_000)) {
    throw new WriteError(400, 'bad order');
  }
  // The schema CHECK counts bytes, so count bytes here too.
  if (typeof input.body_md !== 'string' || new TextEncoder().encode(input.body_md).length > MAX_BODY) {
    throw new WriteError(400, 'body over 1 MB or not text');
  }
  const base = input.base_revision_id;
  if (base !== null && (!Number.isInteger(base) || base < 1)) throw new WriteError(400, 'bad base revision');

  // §6, K2, K9: the admission — the page as this writer may see it, the level, the actor — read
  // against the head the statements below swap on.
  const { target, level, actor, levelChange } = await admitRevision(reader, path, { level: input.level }, options);
  if (base !== (target?.head_revision_id ?? null)) {
    if (!target) throw new WriteError(404, 'not found');
    throw conflict(target);
  }

  // L10: a new page's project is a function of its path; an existing page's
  // project is the one its own row carries (the namespace rule §4.2).
  const project = target !== null ? { id: target.project_id } : await projectForPath(path);
  if (!project) throw new WriteError(404, 'not found');
  const projectId = project.id;

  // No statement below reads `last_insert_rowid()` or `changes()`: D1 does not
  // carry those across a batch's statements, so each row is found by subselect.
  const statements = [
    // The page row appears only on a first save; a base against a missing path
    // writes no page (§6, K9).
    env.DB.prepare(
      `INSERT INTO pages (project_id, path, title, "order", status, source)
       SELECT ?, ?, '', COALESCE(?, 0), 'draft', 'web' WHERE ? IS NULL
       ON CONFLICT (project_id, path) DO NOTHING
       RETURNING id`,
    ).bind(projectId, path, input.order, base),
    // The CAS: only a client whose base is still the head gets a new revision.
    // `RETURNING` names the row this batch wrote, not a re-read head (F8).
    env.DB.prepare(
      `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, description, "order", author_sub, author_name)
       SELECT p.project_id, p.id, ?, ?, ?, ?, ?, ?, ?, ? FROM pages p
       WHERE p.project_id = ? AND p.path = ? AND p.head_revision_id IS ? AND p.status <> 'archived'
       RETURNING id, page_id`,
    ).bind(
      base,
      input.body_md,
      title,
      level,
      description,
      input.order,
      actor.sub ?? 'anonymous',
      authorName(actor),
      projectId,
      path,
      base,
    ),
    // K12: the audit row, in the same transaction and under a guard that only
    // the revision insert above can satisfy (a revision newer than the head).
    // It runs before the head moves, so `o.level` is still the old level.
    env.DB.prepare(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT p.project_id, ?, ?, p.id, n.id, o.level, ?, ?
       FROM pages p
       LEFT JOIN revisions o ON o.id = p.head_revision_id AND o.project_id = p.project_id
       JOIN revisions n ON n.id = (
         SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id
       )
       WHERE p.project_id = ? AND p.path = ? AND n.id > COALESCE(p.head_revision_id, 0)`,
    ).bind(
      actor.sub ?? 'anonymous',
      levelChange ? 'classify' : 'save',
      level,
      JSON.stringify({ path }),
      projectId,
      path,
    ),
    // The head moves to the revision this batch wrote. Its `order` waits on the
    // revision until the publish, so a draft never reorders the live sidebar (F13).
    env.DB.prepare(
      `UPDATE pages SET head_revision_id = (
         SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id
       ), updated_at = datetime('now')
       WHERE project_id = ? AND path = ? AND head_revision_id IS ? AND status <> 'archived'
       RETURNING id`,
    ).bind(projectId, path, base),
  ];

  let result: D1Result[];
  try {
    result = await env.DB.batch(statements);
  } catch (error) {
    // `UNIQUE (page_id, base_revision_id)`: a second writer at this base, so the
    // batch rolled back and nothing was written. Answer the conflict (K9).
    if (/UNIQUE constraint failed/i.test(String(error))) {
      const fresh = visible(reader, await readTarget(path));
      throw fresh ? conflict(fresh) : new WriteError(404, 'not found');
    }
    throw error;
  }

  // Rule (F3): no reader of `meta.changes` on a statement that can fire a
  // writing trigger — the engines disagree on whether a trigger's write counts.
  // RETURNING names the row the CAS itself wrote (K20).
  if (result[3].results.length !== 1) {
    const fresh = visible(reader, await readTarget(path));
    if (!fresh) throw new WriteError(404, 'not found');
    throw conflict(fresh);
  }

  const inserted = result[1].results[0] as { id: number; page_id: number };
  return {
    page_id: inserted.page_id,
    revision_id: inserted.id,
    // Rule (F3): no reader of `meta.changes` on a statement that can fire a
    // writing trigger (the INSERT could fire one); RETURNING reports its row.
    created: result[0].results.length === 1,
  };
}

export interface PublishInput {
  path: string;
  revision_id: number;
  /** The published revision the client saw; `null` when never published. */
  base_published_revision_id: number | null;
}

/**
 * §6 publish: the same compare-and-swap as save, on `published_revision_id`,
 * and `pages.title` / `pages."order"` are written in the same batch (§4: the
 * title caches the published one, so the sidebar needs no join; the order is the
 * published revision's own, N4). Only the head
 * may be published (F3): publishing an older revision would lower the page's
 * effective level without `page:classify`.
 */
export async function publishRevision(
  reader: Reader,
  input: PublishInput,
): Promise<{ page_id: number; revision_id: number }> {
  if (reader.kind === 'agent') throw new WriteError(403, 'agents have read-only access');
  if (!canWrite(reader)) throw new WriteError(403, 'publishing needs page:write');

  const path = canonicalPath(input.path);
  const target = visible(reader, path === '' ? null : await readTarget(path));
  if (!target) throw new WriteError(404, 'not found');
  if (target.source === 'repo') throw new WriteError(409, 'this page is synced from git and read-only in Strata');

  // §2 filters a revision above this reader's clearance, so K2's 404 covers it.
  const revision =
    Number.isInteger(input.revision_id) && input.revision_id > 0 ? await getRevision(reader, input.revision_id) : null;
  if (!revision || revision.page_id !== target.id) throw new WriteError(404, 'not found');
  if (revision.id !== target.head_revision_id) throw conflict(target);

  const base = input.base_published_revision_id;
  if (base !== null && (!Number.isInteger(base) || base < 1)) throw new WriteError(400, 'bad base revision');

  // Audit first, under exactly the guard the CAS below uses, so the row and the
  // publish commit together (§6, K12) and nothing reads `changes()`.
  const result = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT p.project_id, ?, 'publish', p.id, ?, (
         SELECT level FROM revisions r WHERE r.id = ? AND r.project_id = p.project_id
       ), ?, ?
       FROM pages p
       WHERE p.id = ? AND p.project_id = ? AND p.head_revision_id = ? AND p.published_revision_id IS ? AND p.status <> 'archived'`,
    ).bind(
      reader.sub ?? 'anonymous',
      revision.id,
      base,
      revision.level,
      JSON.stringify({ path, title: revision.title }),
      target.id,
      target.project_id,
      revision.id,
      base,
    ),
    env.DB.prepare(
      `UPDATE pages SET published_revision_id = ?, title = ?, status = 'published',
         "order" = COALESCE((
           SELECT "order" FROM revisions r WHERE r.id = ? AND r.project_id = pages.project_id
         ), "order"), updated_at = datetime('now')
       WHERE id = ? AND project_id = ? AND head_revision_id = ? AND published_revision_id IS ? AND status <> 'archived'
       RETURNING id`,
    ).bind(revision.id, revision.title, revision.id, target.id, target.project_id, revision.id, base),
  ]);

  // `meta.changes` also counts a trigger's own UPDATE on `site` (K20), so the
  // CAS reports its row through RETURNING; a trigger change is not the guard.
  if (result[1].results.length !== 1) {
    const fresh = visible(reader, await readTarget(path));
    if (!fresh) throw new WriteError(404, 'not found');
    throw conflict(fresh);
  }

  return { page_id: target.id, revision_id: revision.id };
}

/**
 * §6 archive: audited, invisible to every reader afterwards (§2, K13). It needs
 * `space:manage` but not `page:write`, the head must be visible to the manager,
 * and a git-synced page is read-only on the web (F11).
 */
export async function archivePage(reader: Reader, path: string): Promise<{ page_id: number }> {
  if (reader.kind === 'agent') throw new WriteError(403, 'agents have read-only access');
  if (!reader.perms.includes('space:manage')) throw new WriteError(403, 'archiving needs space:manage');

  const canonical = canonicalPath(path);
  const row = canonical === '' ? null : await readTarget(canonical);
  if (!row || row.status === 'archived' || (row.level !== null && row.level > reader.clearance)) {
    throw new WriteError(404, 'not found');
  }
  if (row.source === 'repo') throw new WriteError(409, 'this page is synced from git and read-only in Strata');

  // The batch swaps only on the head checked above, as save does (F2, R2-P3 N2):
  // a head saved in between (possibly above this manager's clearance) makes the
  // archive a no-op, answered from a fresh look-up.
  const result = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       SELECT p.project_id, ?, 'archive', p.id, p.head_revision_id, r.level, NULL, ?
       FROM pages p
       LEFT JOIN revisions r ON r.id = p.head_revision_id AND r.project_id = p.project_id
       WHERE p.id = ? AND p.project_id = ? AND p.status <> 'archived' AND p.head_revision_id IS ?`,
    ).bind(
      reader.sub ?? 'anonymous',
      JSON.stringify({ path: canonical }),
      row.id,
      row.project_id,
      row.head_revision_id,
    ),
    env.DB.prepare(
      `UPDATE pages SET status = 'archived', updated_at = datetime('now')
       WHERE id = ? AND project_id = ? AND status <> 'archived' AND head_revision_id IS ?
       RETURNING id`,
    ).bind(row.id, row.project_id, row.head_revision_id),
  ]);

  // RETURNING, not `meta.changes`: the generation trigger's UPDATE on `site`
  // would otherwise inflate the count (K20).
  if (result[1].results.length !== 1) {
    const fresh = await readTarget(canonical);
    if (!fresh || fresh.status === 'archived' || (fresh.level !== null && fresh.level > reader.clearance)) {
      throw new WriteError(404, 'not found');
    }
    throw new WriteError(409, 'the page changed while archiving; reload and try again');
  }
  return { page_id: row.id };
}
