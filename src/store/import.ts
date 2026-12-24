import { env } from 'cloudflare:workers';

import { TOP_LEVEL } from '../levels';
import { audit, auditStatement } from './audit';
import { canWrite } from './pages';
import { canonicalPath } from './paths';
import { listProjects, matchProject } from './projects';
import type { Reader } from './types';
import { admitRevision, authorName, WriteError, type Admission, type SaveOptions } from './write';

/** §6: at most 50 revisions per operator batch. */
export const MAX_IMPORT = 50;

const MAX_BODY = 1048576;

export class ImportError extends Error {}

/** K15: the operator secret. Held here so only `src/store/` reads `env`. */
export const operatorToken = (): string | undefined => env.OPERATOR_TOKEN;

/** §6: every operator call runs as this reader, and is audited under it (K12). */
export const operatorReader = (): Reader => ({
  kind: 'system',
  sub: 'operator',
  clearance: TOP_LEVEL,
  perms: ['page:write', 'page:classify', 'space:manage'],
});

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

/** K15: constant-time over fixed-length digests, so neither length nor prefix leaks. */
export async function operatorAuthorised(request: Request): Promise<boolean> {
  const expected = operatorToken();
  if (!expected) return false;

  const header = request.headers.get('authorization') ?? '';
  if (!/^bearer\s/i.test(header)) return false;

  const [a, b] = await Promise.all([digest(header.slice(7).trim()), digest(expected)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export interface ImportEntry {
  path: string;
  title: string;
  level: number;
  body_md: string;
  order?: number;
  /** Land the revision as the page's unpublished head instead of publishing it. */
  draft?: boolean;
  /** L10: an ingest may name the project it means; a different one is refused. */
  project?: string;
}

/**
 * §6.4 upload: one `.md` file as the editor's write of one page. A `null` level or order keeps
 * an existing page's, as does a title the file did not give (`titled: false`).
 */
export interface UploadEntry {
  path: string;
  /** The file's own title, or its name when it gives none — a new page's. */
  title: string;
  titled: boolean;
  level: number | null;
  order: number | null;
  body_md: string;
  project?: string;
}

interface Prepared<E> {
  entry: E;
  /** The entry's own order, or `null` when it named none. */
  order: number | null;
  projectId: number;
}

/**
 * The import path's validation, shared by the operator import and the upload: every entry is
 * checked before anything is written, so one bad file writes no page (K18's twin). The level
 * here is only well-formed (1..top); who may grant it is each caller's rule.
 */
async function prepare<E extends ImportEntry | UploadEntry>(
  reader: Reader,
  entries: readonly E[],
  /** True for an entry whose title the page itself may supply, checked by the caller once it is known. */
  titleLater: (entry: E) => boolean = () => false,
): Promise<Prepared<E>[]> {
  const projects = await listProjects();
  const bytes = new TextEncoder();
  const targets: Prepared<E>[] = [];
  for (const entry of entries) {
    if (typeof entry.path !== 'string' || canonicalPath(entry.path) !== entry.path) {
      throw new ImportError(`bad path: ${String(entry.path)}`);
    }
    if (!titleLater(entry) && (typeof entry.title !== 'string' || entry.title.trim() === '')) throw new ImportError('title is required');
    // A `null` level is the upload's "keep the page's"; the operator import refuses it below.
    if (entry.level !== null && (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > TOP_LEVEL)) {
      throw new ImportError(`level out of range for ${entry.path}`);
    }
    // The schema's CHECK counts bytes, so count bytes here too.
    if (typeof entry.body_md !== 'string' || bytes.encode(entry.body_md).length > MAX_BODY) {
      throw new ImportError(`body over 1 MB or not text: ${entry.path}`);
    }
    const project = matchProject(projects, entry.path);
    if (!project) throw new ImportError(`no project for ${entry.path}`);
    if (entry.project !== undefined && entry.project !== project.slug) {
      await audit(reader, {
        action: 'sync_conflict',
        projectId: project.id,
        detail: { path: entry.path, originPath: entry.path, named: entry.project, expected: project.slug },
      });
      throw new ImportError(`project ${JSON.stringify(entry.project)} does not own ${entry.path}`);
    }
    targets.push({ entry, order: Number.isInteger(entry.order) ? (entry.order as number) : null, projectId: project.id });
  }
  return targets;
}

/**
 * §6 operator import (K15): each entry becomes a revision and the page's new
 * published head. `reader` is the operator, so the store still owns the
 * permission and level checks. Every entry is validated before anything is
 * written, and the whole batch (pages, revisions, audit rows) is one D1 batch,
 * so a failure leaves nothing behind and every write has its audit row. The
 * project is L10's assignment for the entry's path; an entry that names
 * another project is refused, audited `sync_conflict`, and writes no page.
 *
 * The operator's rules are this function's own — the clearance is the ceiling and a level may
 * change without a recheck — while the editor's upload (`uploadPages`, N3 §6.4) goes through the
 * save's admission first; the two share `prepare`, never their rules.
 */
export async function importPages(
  reader: Reader,
  entries: readonly ImportEntry[],
  extra?: { action: string; detail: unknown },
): Promise<number[]> {
  if (!canWrite(reader)) throw new ImportError('import needs page:write');
  if (entries.length === 0) throw new ImportError('nothing to import');
  if (entries.length > MAX_IMPORT) throw new ImportError(`at most ${MAX_IMPORT} revisions per batch`);
  // The operator's clearance is the ceiling: a level above it is refused, whatever the page.
  for (const entry of entries) {
    if (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > reader.clearance) {
      throw new ImportError(`level out of range for ${entry.path}`);
    }
  }
  const targets = await prepare(reader, entries);

  const statements: D1PreparedStatement[] = [];
  for (const { entry, projectId } of targets) {
    const order = Number.isInteger(entry.order) ? (entry.order as number) : 0;
    statements.push(
      env.DB.prepare(
        `INSERT INTO pages (project_id, path, title, "order", status, source) VALUES (?, ?, '', ?, 'draft', 'web')
         ON CONFLICT (project_id, path) DO NOTHING`,
      ).bind(projectId, entry.path, order),
      env.DB.prepare(
        `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, description, author_sub, author_name)
         SELECT p.project_id, p.id, p.head_revision_id, ?, ?, ?, COALESCE((
           SELECT h.description FROM revisions h WHERE h.id = p.head_revision_id AND h.project_id = p.project_id
         ), ''), ?, ?
         FROM pages p WHERE p.project_id = ? AND p.path = ?`,
      ).bind(
        entry.body_md,
        entry.title,
        entry.level,
        reader.sub ?? 'operator',
        'Operator',
        projectId,
        entry.path,
      ),
      // K12, inside the same transaction. D1 does not carry `last_insert_rowid()`
      // across batch statements, so the new revision is this page's newest one;
      // the published level is read before the update below moves it.
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, 'operator_import', p.id,
                (SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id),
                r.level, ?, ?
         FROM pages p
         LEFT JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
         WHERE p.project_id = ? AND p.path = ?`,
      ).bind(reader.sub ?? 'anonymous', entry.level, JSON.stringify({ path: entry.path }), projectId, entry.path),
      // A D1 batch is one transaction, so this page's newest revision is the one inserted above.
      env.DB.prepare(
        entry.draft
          ? `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 "order" = ?, status = 'draft', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`
          : `UPDATE pages
             SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
                 title = ?, "order" = ?, status = 'published', updated_at = datetime('now')
             WHERE project_id = ? AND path = ?`,
      ).bind(...(entry.draft ? [order, projectId, entry.path] : [entry.title, order, projectId, entry.path])),
    );
  }

  if (extra) statements.push(auditStatement(reader, { action: extra.action, detail: extra.detail }));

  const results = await env.DB.batch(statements);
  return entries.map((_, index) => results[index * 4 + 1].meta.last_row_id);
}

/**
 * The paths of the admitted entries whose head is no longer the one their admission saw — one
 * bind, a JSON array of `[project_id, path, base]`. An entry holds if its page still has that
 * head and is not archived, or, admitted as new (`base` null), no page is there yet.
 */
const LOST_HEADS = `SELECT json_extract(e.value, '$[1]') AS path FROM json_each(?) e
  WHERE NOT EXISTS (
    SELECT 1 FROM pages p
    WHERE p.project_id = json_extract(e.value, '$[0]') AND p.path = json_extract(e.value, '$[1]')
      AND p.head_revision_id IS json_extract(e.value, '$[2]') AND p.status <> 'archived'
  ) AND NOT (json_extract(e.value, '$[2]') IS NULL AND NOT EXISTS (
    SELECT 1 FROM pages p WHERE p.project_id = json_extract(e.value, '$[0]') AND p.path = json_extract(e.value, '$[1]')
  ))`;

/**
 * §6.4 upload (K2, K9, K12, K14, L10): the import path's validation (`prepare`), then — for every
 * entry, before anything is written — the editor's admission, `admitRevision`, the one rule the
 * save uses: a hidden or archived page is the 404, a git-synced page the 409, a level change
 * needs `page:classify` and the IdP recheck, an unnamed level or order keeps the page's, and a new
 * page takes the default level. The batch writes each page on the head its admission saw
 * (`Admission.base`) and is all-or-nothing: its first statement raises unless every one of those
 * heads still holds, so a write that lands in between leaves nothing of the upload behind —
 * nothing here overwrites a page the writer could not see — and the upload answers the 409
 * naming that page. Each page's row is a `source_upload` (a `classify` when the level changed)
 * under the session's actor; the caller's own site-level row (`extra`) closes the batch, so a
 * failed audit insert refuses everything (K12).
 *
 * The operator import keeps its own rules, and rightly: there the operator's clearance is the
 * ceiling (K15) — it may re-publish an archived page or set a level without a recheck, which is
 * right for the one reader the store trusts above the ladder and wrong for a session.
 */
export async function uploadPages(
  reader: Reader,
  entries: readonly UploadEntry[],
  extra?: { action: string; detail: unknown },
  options: SaveOptions = {},
): Promise<number[]> {
  if (!canWrite(reader)) throw new WriteError(403, 'saving needs page:write');
  if (entries.length === 0) throw new ImportError('nothing to import');
  if (entries.length > MAX_IMPORT) throw new ImportError(`at most ${MAX_IMPORT} revisions per batch`);
  const targets = await prepare(reader, entries, (entry) => !entry.titled);
  const admissions: Admission[] = [];
  for (const { entry } of targets) admissions.push(await admitRevision(reader, entry.path, { level: entry.level }, options));
  // §6: a declared level the writer cannot grant is refused outright — a file states it, unlike an
  // editor's form, so it never silently lands at the default. After the admission, so a page the
  // writer cannot see keeps the editor's 404 (K2), whatever the file declares.
  for (const entry of entries) {
    if (entry.level !== null && entry.level > reader.clearance) throw new WriteError(403, `level must be 1..${reader.clearance}`);
  }

  const statements: D1PreparedStatement[] = [];
  targets.forEach(({ entry, order, projectId }, index) => {
    const { target, base, level, actor, levelChange } = admissions[index];
    const title = entry.titled ? entry.title : (target?.title ?? entry.title);
    // A new root page from an untitled `index.md` has neither a title nor a name to take.
    if (title.trim() === '') throw new ImportError('title is required');
    statements.push(
      // The page row appears only for a new page (a `null` base).
      env.DB.prepare(
        `INSERT INTO pages (project_id, path, title, "order", status, source)
         SELECT ?, ?, '', 0, 'draft', 'web' WHERE ? IS NULL
         ON CONFLICT (project_id, path) DO NOTHING`,
      ).bind(projectId, entry.path, base),
      // On the head the admission saw, and never an archived page (K9).
      env.DB.prepare(
        `INSERT INTO revisions (project_id, page_id, base_revision_id, body_md, title, level, description, author_sub, author_name)
         SELECT p.project_id, p.id, p.head_revision_id, ?, ?, ?, COALESCE((
           SELECT h.description FROM revisions h WHERE h.id = p.head_revision_id AND h.project_id = p.project_id
         ), ''), ?, ? FROM pages p
         WHERE p.project_id = ? AND p.path = ? AND p.head_revision_id IS ? AND p.status <> 'archived'
         RETURNING id`,
      ).bind(entry.body_md, title, level, actor.sub ?? 'anonymous', authorName(actor), projectId, entry.path, base),
      // K12, in the same transaction, under the gate only the revision insert above can satisfy
      // (a revision newer than the head); it runs before the head moves, so `o.level` is the old level.
      env.DB.prepare(
        `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
         SELECT p.project_id, ?, ?, p.id, n.id, o.level, ?, ?
         FROM pages p
         LEFT JOIN revisions o ON o.id = p.head_revision_id AND o.project_id = p.project_id
         JOIN revisions n ON n.id = (
           SELECT max(id) FROM revisions x WHERE x.page_id = p.id AND x.project_id = p.project_id
         )
         WHERE p.project_id = ? AND p.path = ? AND n.id > COALESCE(p.head_revision_id, 0)`,
      ).bind(actor.sub ?? 'anonymous', levelChange ? 'classify' : 'source_upload', level, JSON.stringify({ path: entry.path }), projectId, entry.path),
      // The upload publishes what it writes; an unnamed order keeps the page's (N4).
      env.DB.prepare(
        `UPDATE pages
         SET head_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
             published_revision_id = (SELECT max(id) FROM revisions WHERE page_id = pages.id AND project_id = pages.project_id),
             title = ?, "order" = COALESCE(?, "order"), status = 'published', updated_at = datetime('now')
         WHERE project_id = ? AND path = ? AND head_revision_id IS ? AND status <> 'archived'
         RETURNING id`,
      ).bind(title, order, projectId, entry.path, base),
    );
  });

  if (extra) statements.push(auditStatement(reader, { action: extra.action, detail: extra.detail }));

  const heads = JSON.stringify(targets.map(({ entry, projectId }, index) => [projectId, entry.path, admissions[index].base]));
  // §6.4, K9: first in the transaction, so no write of the batch can precede the check. A lost
  // head makes `json()` raise, which rolls the whole batch back.
  const headsHold = env.DB.prepare(`SELECT json(CASE WHEN EXISTS (${LOST_HEADS}) THEN '{' ELSE '1' END)`).bind(heads);

  let results: D1Result[];
  try {
    [, ...results] = await env.DB.batch([headsHold, ...statements]);
  } catch (error) {
    if (/malformed JSON/i.test(String(error))) {
      const lost = await env.DB.prepare(`${LOST_HEADS} LIMIT 1`).bind(heads).first<{ path: string }>();
      throw new WriteError(409, `someone else wrote ${lost?.path ?? 'this page'} first`);
    }
    // `UNIQUE (page_id, base_revision_id)`: another writer took this head first (K9); the batch
    // rolled back and nothing was written.
    if (/UNIQUE constraint failed/i.test(String(error))) throw new WriteError(409, 'someone else wrote this page first');
    throw error;
  }
  targets.forEach(({ entry }, index) => {
    // Cannot fire while the check above holds; it keeps a skipped write from ever answering 201.
    if (results[index * 4 + 3].results.length !== 1) throw new WriteError(409, `someone else wrote ${entry.path} first`);
  });
  return targets.map((_, index) => (results[index * 4 + 1].results[0] as { id: number }).id);
}
