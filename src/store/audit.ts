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

/** Reading the log needs `space:manage`; it is the only read path on `audit`. */
export async function listAudit(reader: Reader, limit = 50): Promise<AuditRow[]> {
  if (!reader.perms.includes('space:manage')) return [];
  const { results } = await env.DB.prepare(
    `SELECT id, at, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json
     FROM audit ORDER BY id DESC LIMIT ?`,
  )
    .bind(limit)
    .all<AuditRow>();
  return results;
}
