import { env } from 'cloudflare:workers';

import type { Page, PageSummary, Reader } from './types';

// Visibility (§2): published page, published revision's level ≤ clearance.
// ponytail: page:write access to unpublished heads is P1, with the rest of K1–K5.
const VISIBLE = `p.status = 'published' AND r.level <= ?`;

const SUMMARY_COLUMNS = `p.id, p.path, p.title, p."order" AS "order"`;

export async function getPage(reader: Reader, path: string): Promise<Page | null> {
  const row = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}, r.body_md, r.level
       FROM pages p JOIN revisions r ON r.id = p.published_revision_id
      WHERE p.path = ? AND ${VISIBLE}`,
  )
    .bind(path, reader.clearance)
    .first<Page>();
  return row ?? null;
}

export async function listPages(reader: Reader): Promise<PageSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SUMMARY_COLUMNS}
       FROM pages p JOIN revisions r ON r.id = p.published_revision_id
      WHERE ${VISIBLE}
      ORDER BY p."order", p.title`,
  )
    .bind(reader.clearance)
    .all<PageSummary>();
  return results;
}
