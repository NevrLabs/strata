import { env } from 'cloudflare:workers';

import type { Page, Reader } from './types';

export interface AuditEntry {
  action: string;
  pageId?: number | null;
  revisionId?: number | null;
  fromLevel?: number | null;
  toLevel?: number | null;
  detail?: unknown;
}

/**
 * Append-only (K12): this module inserts and nothing else. Schema triggers in
 * `migrations/0001_init.sql` reject any UPDATE or DELETE on `audit`.
 */
export const auditStatement = (actor: Reader, entry: AuditEntry): D1PreparedStatement =>
  env.DB.prepare(
    `INSERT INTO audit (actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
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
 * K12: a view of a top-level page is audited after the response, through
 * `ctx.waitUntil`. Lower levels write nothing, so ordinary reads stay cheap.
 */
export function auditRead(
  reader: Reader,
  page: Pick<Page, 'id' | 'revision_id' | 'level'>,
  topLevel: number,
  via?: 'search',
): Promise<void> | undefined {
  if (page.level !== topLevel) return undefined;
  return audit(reader, {
    action: 'read',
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
 * see: a row that names no page (a system event) always, and otherwise a row
 * whose page's head is at or below the reader's clearance and whose own levels
 * are too. A page above the clearance leaves no trace here, so the log cannot
 * tell a hidden page from a missing one.
 */
export async function listAudit(reader: Reader, limit = 50): Promise<AuditRow[]> {
  if (!reader.perms.includes('space:manage')) return [];
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.at, a.actor_sub, a.action, a.page_id, a.revision_id, a.from_level, a.to_level, a.detail_json
     FROM audit a
     LEFT JOIN pages p ON p.id = a.page_id
     LEFT JOIN revisions h ON h.id = p.head_revision_id
     WHERE a.page_id IS NULL
       OR (h.level IS NOT NULL AND h.level <= ?
           AND (a.from_level IS NULL OR a.from_level <= ?)
           AND (a.to_level IS NULL OR a.to_level <= ?))
     ORDER BY a.id DESC LIMIT ?`,
  )
    .bind(reader.clearance, reader.clearance, reader.clearance, limit)
    .all<AuditRow>();
  return results;
}
