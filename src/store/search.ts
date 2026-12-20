import { env } from 'cloudflare:workers';

import { plainText } from '../render/markdown';
import { projectOfPathSql, restrictedMode } from './projects';
import type { Reader, SearchHit } from './types';

export const SEARCH_LIMIT = 20;

/** K3: `%`, `_` and the escape character itself become literals. */
const escapeLike = (query: string): string => query.replace(/[\\%_]/g, (char) => '\\' + char);

/**
 * §3: `LIKE` over the published revision's title and body, with the visibility
 * rule in the same SQL, so a snippet can only come from a row the reader may
 * see. In `teaser` mode a published page above the reader joins as `{title,
 * level}` alone — no snippet, never the body (K2 teaser, K3).
 */
export async function searchPages(reader: Reader, query: string): Promise<SearchHit[]> {
  const pattern = `%${escapeLike(query)}%`;
  const { results } = await env.DB.prepare(
    `SELECT p.id,
            p.project_id,
            r.id AS revision_id,
            r.level,
            p.path,
            r.title,
            substr(r.body_md, max(1, instr(lower(r.body_md), lower(?)) - 40), 160) AS snippet
     FROM pages p
     JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
     WHERE p.status = 'published'
       AND r.level <= ?
       AND p.project_id = ${projectOfPathSql('p')}
       AND (r.title LIKE ? ESCAPE '\\' OR r.body_md LIKE ? ESCAPE '\\')
     ORDER BY p."order", r.title
     LIMIT ${SEARCH_LIMIT}`,
  )
    .bind(query, reader.clearance, pattern, pattern)
    .all<SearchHit>();

  // The SQL window is raw Markdown; the reader gets its text. The visibility rule
  // is the SQL above, unchanged (K3); the audited read (K12) is the routes'
  // `auditTopRead`. A window cut inside a link may keep its address: clipping,
  // not redaction.
  const visible = results.map((hit) => ({ ...hit, snippet: plainText(hit.snippet) }));
  if ((await restrictedMode()) !== 'teaser') return visible;

  const room = SEARCH_LIMIT - visible.length;
  if (room <= 0) return visible;
  const { results: teasers } = await env.DB.prepare(
    `SELECT p.id, p.project_id, r.id AS revision_id, r.level, p.path, r.title, '' AS snippet
     FROM pages p
     JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
     WHERE p.status = 'published'
       AND r.level > ?
       AND p.project_id = ${projectOfPathSql('p')}
       AND r.title LIKE ? ESCAPE '\\'
     ORDER BY p."order", r.title
     LIMIT ${room}`,
  )
    .bind(reader.clearance, pattern)
    .all<SearchHit>();
  return [...visible, ...teasers.map((hit) => ({ ...hit, teaser: true }))];
}
