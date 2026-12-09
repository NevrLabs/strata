import { env } from 'cloudflare:workers';

import type { Page, PageSummary, Reader } from './types';

/** §2: a reader with `page:write` also sees draft heads. */
export const canWrite = (reader: Reader): boolean => reader.perms.includes('page:write');

/**
 * §2, the only definition of page visibility.
 *
 * The join lands on the revision §2 makes authoritative for the page's status:
 * published → its published revision, draft → its head revision. Archived pages
 * join nothing and are invisible to every reader (§2, K13).
 */
export const VISIBLE_FROM = `
  FROM pages p
  JOIN revisions r
    ON r.id = CASE p.status
                WHEN 'published' THEN p.published_revision_id
                WHEN 'draft' THEN p.head_revision_id
              END`;

/** Bind order for this fragment: level predicate, then the `page:write` flag. */
export const VISIBLE_WHERE = `r.level <= ? AND (p.status = 'published' OR (p.status = 'draft' AND ? = 1))`;

// A draft's title comes from its head revision; `pages.title` only caches a
// published title (§4).
const SUMMARY_COLUMNS = `p.id, p.path,
  CASE WHEN p.status = 'draft' THEN r.title ELSE p.title END AS title,
  p."order", p.status`;

export async function getPage(reader: Reader, path: string): Promise<Page | null> {
  const row = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}, p.origin_path, r.id AS revision_id, r.body_md, r.level
     ${VISIBLE_FROM}
     WHERE p.path = ? AND ${VISIBLE_WHERE}`,
  )
    .bind(path, reader.clearance, canWrite(reader) ? 1 : 0)
    .first<Page>();
  return row ?? null;
}

/** Every page this reader may see, in sidebar order (§3: `order`, then `title`). */
export async function listPages(reader: Reader): Promise<PageSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}
     ${VISIBLE_FROM}
     WHERE ${VISIBLE_WHERE}
     ORDER BY p."order", p.title`,
  )
    .bind(reader.clearance, canWrite(reader) ? 1 : 0)
    .all<PageSummary>();
  return results;
}

/**
 * K3: which of `paths` this reader can see. One query for every link on a page,
 * so a link to an invisible page renders as plain text with no extra lookups.
 */
export async function visiblePaths(reader: Reader, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  // One JSON parameter, not one `?` per link: D1 caps a statement at 100 bindings.
  const { results } = await env.DB.prepare(
    `SELECT p.path
     ${VISIBLE_FROM}
     WHERE p.path IN (SELECT value FROM json_each(?)) AND ${VISIBLE_WHERE}`,
  )
    .bind(JSON.stringify(paths), reader.clearance, canWrite(reader) ? 1 : 0)
    .all<{ path: string }>();
  return new Set(results.map((row) => row.path));
}
