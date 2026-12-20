import { env } from 'cloudflare:workers';

import { projectOfPathSql, restrictedMode } from './projects';
import type { Page, PageSummary, Reader } from './types';

/** §2: a reader with `page:write` also sees draft heads. */
export const canWrite = (reader: Reader): boolean => reader.perms.includes('page:write');

/**
 * §2, the only definition of page visibility.
 *
 * The join lands on the revision §2 makes authoritative for the page's status:
 * published → its published revision, draft → its head revision. Archived pages
 * join nothing and are invisible to every reader (§2, K13). The project is
 * equated on both sides (the namespace rule, §4.2): a row of another project —
 * or one whose stored project is not the one its path names (L10) — is absent.
 */
export const VISIBLE_FROM = `
  FROM pages p
  JOIN revisions r
    ON r.id = CASE p.status
                WHEN 'published' THEN p.published_revision_id
                WHEN 'draft' THEN p.head_revision_id
              END
   AND r.project_id = p.project_id`;

/** Bind order for this fragment: level predicate, then the `page:write` flag. */
export const VISIBLE_WHERE = `r.level <= ? AND (p.status = 'published' OR (p.status = 'draft' AND ? = 1)) AND p.project_id = ${projectOfPathSql('p')}`;

// A draft's title comes from its head revision; `pages.title` only caches a
// published title (§4).
const SUMMARY_COLUMNS = `p.id, p.path,
  CASE WHEN p.status = 'draft' THEN r.title ELSE p.title END AS title,
  p."order", p.status`;

export async function getPage(reader: Reader, path: string): Promise<Page | null> {
  const row = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}, p.origin_path, p.project_id, r.id AS revision_id, r.body_md, r.level
     ${VISIBLE_FROM}
     WHERE p.path = ? AND ${VISIBLE_WHERE}`,
  )
    .bind(path, reader.clearance, canWrite(reader) ? 1 : 0)
    .first<Page>();
  return row ?? null;
}

/**
 * Every page this reader may see, in sidebar order (§3: `order`, then `title`).
 * In `teaser` mode (K2 teaser) the same visibility query plus one more select
 * of `{title, level}` over published pages above the reader's clearance; a
 * draft, an archived page and a row of another project stay absent (K3).
 */
export async function listPages(reader: Reader): Promise<PageSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}
     ${VISIBLE_FROM}
     WHERE ${VISIBLE_WHERE}
     ORDER BY p."order", p.title`,
  )
    .bind(reader.clearance, canWrite(reader) ? 1 : 0)
    .all<PageSummary>();
  if ((await restrictedMode()) !== 'teaser') return results;

  const { results: teasers } = await env.DB.prepare(
    `SELECT p.id, p.path, r.title, p."order", p.status, r.level
     FROM pages p
     JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
     WHERE p.status = 'published' AND r.level > ? AND p.project_id = ${projectOfPathSql('p')}
     ORDER BY p."order", r.title`,
  )
    .bind(reader.clearance)
    .all<PageSummary & { level: number }>();
  return [...results, ...teasers.map((row) => ({ ...row, teaser: true }))];
}

/**
 * K3: which of `paths` this reader can see. One query for every link on a page,
 * so a link to an invisible page renders as plain text with no extra lookups.
 * In `teaser` mode a published page above the reader is listed too: the listing
 * and visiblePaths are one visibility set (K3).
 */
export async function visiblePaths(reader: Reader, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  // One JSON parameter, not one `?` per link: D1 caps a statement at 100 bindings.
  const listed = JSON.stringify(paths);
  const { results } = await env.DB.prepare(
    `SELECT p.path
     ${VISIBLE_FROM}
     WHERE p.path IN (SELECT value FROM json_each(?)) AND ${VISIBLE_WHERE}`,
  )
    .bind(listed, reader.clearance, canWrite(reader) ? 1 : 0)
    .all<{ path: string }>();
  const visible = new Set(results.map((row) => row.path));
  if ((await restrictedMode()) !== 'teaser') return visible;

  const { results: teasers } = await env.DB.prepare(
    `SELECT p.path
     FROM pages p
     JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
     WHERE p.path IN (SELECT value FROM json_each(?)) AND p.status = 'published'
       AND p.project_id = ${projectOfPathSql('p')}`,
  )
    .bind(listed)
    .all<{ path: string }>();
  for (const row of teasers) visible.add(row.path);
  return visible;
}

/** One teaser page as the 403 Restricted page carries it: title and level only. */
export interface TeaserPage {
  id: number;
  project_id: number;
  path: string;
  title: string;
  level: number;
  revision_id: number;
}

/**
 * K2 teaser: a published, non-archived page at `path` whose published level is
 * above the reader's clearance, only in `teaser` mode. The body is never read.
 */
export async function getTeaser(reader: Reader, path: string): Promise<TeaserPage | null> {
  if ((await restrictedMode()) !== 'teaser') return null;
  const row = await env.DB.prepare(
    `SELECT p.id, p.project_id, p.path, r.title, r.level, r.id AS revision_id
     FROM pages p
     JOIN revisions r ON r.id = p.published_revision_id AND r.project_id = p.project_id
     WHERE p.path = ? AND p.status = 'published' AND r.level > ? AND p.project_id = ${projectOfPathSql('p')}`,
  )
    .bind(path, reader.clearance)
    .first<TeaserPage>();
  return row ?? null;
}
