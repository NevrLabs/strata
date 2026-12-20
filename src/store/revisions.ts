import { env } from 'cloudflare:workers';

import { canWrite } from './pages';
import { projectOfPathSql } from './projects';
import type { Reader, Revision } from './types';

const COLUMNS = `r.id, r.page_id, r.body_md, r.title, r.level, r.author_sub, r.author_name, r.created_at`;

/**
 * §2: a revision is visible when its level ≤ clearance and its page is not
 * archived, with the project equated on both sides (the namespace rule, §4.2).
 * A reader without `page:write` sees only the published revision of a
 * published page; a writer also sees the rest of a live page's history.
 */
const VISIBLE = `r.level <= ?
  AND EXISTS (SELECT 1 FROM pages p WHERE p.id = r.page_id AND p.project_id = r.project_id
    AND p.project_id = ${projectOfPathSql('p')} AND (
    (p.status = 'published' AND p.published_revision_id = r.id) OR (p.status <> 'archived' AND ? = 1)))`;

export async function getRevision(reader: Reader, id: number): Promise<Revision | null> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM revisions r WHERE r.id = ? AND ${VISIBLE}`)
    .bind(id, reader.clearance, canWrite(reader) ? 1 : 0)
    .first<Revision>();
  return row ?? null;
}

/**
 * History: only the revisions this reader may see, newest first, no hidden
 * counter. Scoped to the page's project as well as its id.
 */
export async function listRevisions(reader: Reader, pageId: number): Promise<Revision[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM revisions r
     WHERE r.page_id = ? AND r.project_id = (
       SELECT p.project_id FROM pages p WHERE p.id = ? AND p.project_id = ${projectOfPathSql('p')}
     ) AND ${VISIBLE}
     ORDER BY r.id DESC`,
  )
    .bind(pageId, pageId, reader.clearance, canWrite(reader) ? 1 : 0)
    .all<Revision>();
  return results;
}

/** §2: a diff is visible when both of its revisions are. Anything less is one 404. */
export async function getDiff(
  reader: Reader,
  beforeId: number,
  afterId: number,
): Promise<{ before: Revision; after: Revision } | null> {
  const before = await getRevision(reader, beforeId);
  const after = await getRevision(reader, afterId);
  return before && after && before.page_id === after.page_id ? { before, after } : null;
}
