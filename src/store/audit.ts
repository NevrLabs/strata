import { env } from 'cloudflare:workers';

import { projectOfPathSql } from './projects';
import type { Page, Reader } from './types';

export interface AuditEntry {
  action: string;
  projectId?: number | null;
  pageId?: number | null;
  revisionId?: number | null;
  fromLevel?: number | null;
  toLevel?: number | null;
  detail?: unknown;
}

/**
 * Append-only (K12): this module inserts and nothing else. Schema triggers in
 * `migrations/0001_init.sql` reject any UPDATE or DELETE on `audit` (the L6
 * maintenance window is the one admitted exception).
 */
export const auditStatement = (actor: Reader, entry: AuditEntry): D1PreparedStatement =>
  env.DB.prepare(
    `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
     VALUES (COALESCE(?, (SELECT project_id FROM pages WHERE id = ?)), ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    entry.projectId ?? null,
    // §4.3: a page-linked row carries its page's project when the caller names
    // none (the editor, diff and API revision reads); a site-level event has no
    // page, so its row keeps NULL, which is what NULL is reserved for.
    entry.pageId ?? null,
    actor.sub ?? 'anonymous',
    entry.action,
    entry.pageId ?? null,
    entry.revisionId ?? null,
    entry.fromLevel ?? null,
    entry.toLevel ?? null,
    entry.detail === undefined ? null : JSON.stringify(entry.detail),
  );

export async function audit(actor: Reader, entry: AuditEntry): Promise<void> {
  await auditStatement(actor, entry).run();
}

/**
 * K12: a view of a top-level page is audited inline, before the response is
 * returned (`auditTopRead` awaits this). Lower levels write nothing, so
 * ordinary reads stay cheap.
 */
export function auditRead(
  reader: Reader,
  page: Pick<Page, 'id' | 'revision_id' | 'level'> & { project_id?: number | null },
  topLevel: number,
  via?: 'search',
): Promise<void> | undefined {
  if (page.level !== topLevel) return undefined;
  return audit(reader, {
    action: 'read',
    projectId: page.project_id ?? null,
    pageId: page.id,
    revisionId: page.revision_id,
    toLevel: page.level,
    // `via` tells a search snippet from a page view in the trail (K12).
    detail: { kind: reader.kind, ...(via ? { via } : {}) },
  });
}

export interface AuditRow {
  id: number;
  at: string;
  actor_sub: string;
  action: string;
  project_id: number | null;
  page_id: number | null;
  revision_id: number | null;
  from_level: number | null;
  to_level: number | null;
  detail_json: string | null;
}

/**
 * Reading the log needs `space:manage`; it is the only read path on `audit`.
 *
 * K2: the permission is not a clearance. A row shows only what the reader may
 * see. A row that names a page shows when that page is at or below the
 * reader's clearance and the row carries no level above it. A row that names
 * no page (a system event) shows unless its detail points at a page above the
 * clearance: a sync's refusal names the page it refused, by path or by file,
 * and would otherwise tell a limited manager that the page exists (R-P8 M1).
 * So a page above the clearance leaves no trace here, and the log cannot tell
 * a hidden page from a missing one.
 *
 * A page's level is the higher of its head and its published level: a reader
 * may not read a page whose published level is above them, whatever its draft
 * says (R-P8 m2). The project is equated on both sides of every join, and a
 * page whose stored project is not the one its path names (L10) is absent.
 */
export async function listAudit(reader: Reader, limit = 50): Promise<AuditRow[]> {
  if (!reader.perms.includes('space:manage')) return [];
  const { results } = await env.DB.prepare(
    `WITH seen AS MATERIALIZED (
       -- Classifying the pages above is cheap. The cost is the probe of the
       -- pages table by path and origin path for every page-less row the scan
       -- meets below: about 100 ms at 100k audit rows and 5k pages, for a
       -- reader below the top level. A reader at the top level hides nothing,
       -- so give that reader the unfiltered query when this reaches a trace.
       SELECT p.id,
              h.id IS NOT NULL AND MAX(h.level, COALESCE(s.level, 0)) <= ?1 AS ok
       FROM pages p
       LEFT JOIN revisions h ON h.id = p.head_revision_id AND h.project_id = p.project_id
       LEFT JOIN revisions s ON s.id = p.published_revision_id AND s.project_id = p.project_id
       WHERE p.project_id = ${projectOfPathSql('p')}
     ),
     rows AS (
       SELECT a.*,
              json_extract(CASE WHEN json_valid(a.detail_json) THEN a.detail_json END, '$.path') AS page_path,
              json_extract(CASE WHEN json_valid(a.detail_json) THEN a.detail_json END, '$.originPath') AS origin_path
       FROM audit a
     )
     SELECT id, at, actor_sub, action, project_id, page_id, revision_id, from_level, to_level, detail_json
     FROM rows
     WHERE (page_id IS NOT NULL
            AND (SELECT ok FROM seen WHERE id = page_id) = 1
            AND (from_level IS NULL OR from_level <= ?1)
            AND (to_level IS NULL OR to_level <= ?1))
        OR (page_id IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM pages d
              WHERE (SELECT ok FROM seen WHERE id = d.id) = 0
                AND d.project_id = ${projectOfPathSql('d')}
                AND (d.path = rows.page_path OR d.origin_path = rows.origin_path)))
     ORDER BY id DESC LIMIT ?2`,
  )
    .bind(reader.clearance, limit)
    .all<AuditRow>();
  return results;
}
