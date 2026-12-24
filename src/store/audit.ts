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
 * K12: a write whose audit row could not be written refused. The site's trigger reports it as
 * `audit_refused` (the label says what happened) rather than as a generic pull failure.
 */
export class AuditRefused extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'AuditRefused';
  }
}

/**
 * K12: what to throw when a batch that carries audit rows failed. The database names no
 * statement, so the rows are tried again alone, in a batch whose last statement always fails —
 * nothing is ever written. Refused there with the batch's own error: `AuditRefused`. Otherwise
 * the batch failed for another reason (the write pause, a failing page write) and its error
 * stands.
 */
export async function asAuditRefusal(actor: Reader, actions: readonly string[], cause: unknown): Promise<unknown> {
  try {
    await env.DB.batch([...actions.map((action) => auditStatement(actor, { action })), env.DB.prepare(`SELECT json('{')`)]);
  } catch (error) {
    // The rows failing some other way, or only the last statement, is no evidence about the batch.
    if (!/malformed JSON/i.test(String(error))) return new AuditRefused(cause);
  }
  return cause;
}

/**
 * §6.4: whether a trigger on this site recorded this build — its `build_queued` row names it, so
 * that trigger was answered and the build is its to end.
 */
export async function triggerRecorded(_reader: Reader, buildId: number): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 FROM audit WHERE action = 'build_queued' AND json_extract(detail_json, '$.buildId') = ?`)
    .bind(buildId)
    .first();
  return row !== null;
}

/**
 * N3 — §4.3/K12: a manual trigger's two rows (§6.4, `project_trigger` and the `build_queued`
 * it caused), in one batch before the ingest runs: a failed audit insert refuses the step.
 */
export async function recordTrigger(
  actor: Reader,
  detail: { projectId: number; project: string; trigger: string; buildId: number; created: boolean },
): Promise<void> {
  await env.DB.batch([
    auditStatement(actor, {
      action: 'project_trigger',
      projectId: detail.projectId,
      detail: { project: detail.project, trigger: detail.trigger },
    }),
    auditStatement(actor, { action: 'build_queued', projectId: detail.projectId, detail }),
  ]);
}

/**
 * L6 (N3): `AUDIT_RETENTION_DAYS` as the process holding the table reads it. Unset, empty, 0
 * or anything but a positive whole number keeps every row — D-6's default, fail-closed to keep.
 */
export function parseRetentionDays(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const days = Number(raw);
  return Number.isInteger(days) && days > 0 ? days : null;
}

/** L6: the site's own setting (a Worker var at provision, a line of the Bun site's env file). */
export const auditRetentionDays = (): number | null =>
  parseRetentionDays((env as unknown as { AUDIT_RETENTION_DAYS?: string }).AUDIT_RETENTION_DAYS);

/** L6: the retention run's own actor — the site's tick, nobody's session. */
const retentionActor: Reader = { kind: 'system', sub: 'system', clearance: 1, perms: [] };

/**
 * L6 (N3): the retention run — the window, the `audit_purge` row, the delete and the window's
 * close in one transaction. `audit.at` is `datetime('now')` (UTC, `YYYY-MM-DD HH:MM:SS`), so the
 * cutoff is spelled the same way and the string comparison is the clock's.
 *
 * This is the **one** `DELETE FROM audit` the codebase carries: `audit_no_delete` admits it only
 * while `maintenance.purging = 1` (N1's window clause — an absent row refuses it too), the
 * window opens and closes inside the batch, and the K12 guard (`scripts/guards.mjs`) admits
 * exactly this statement in this file. `deleted` is counted **inside the batch** — the row's own
 * `json_set` subselect, written before the delete, over the same snapshot the delete acts on —
 * because nothing else serialises runs: retention takes no lease and no host call (§6.3, L6), so
 * two runtimes may purge at once and each row must name what its own transaction deleted. A
 * failed audit insert rolls the whole batch back — the deleted rows return and the window stays
 * closed (K12).
 */
const PURGE_AUDIT_SQL = 'DELETE FROM audit WHERE at < ?';

export async function purgeAudit(days: number): Promise<{ cutoff: string; deleted: number }> {
  if (!Number.isInteger(days) || days <= 0) throw new RangeError('purgeAudit needs a positive whole number of days');
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
  const [, row] = await env.DB.batch([
    env.DB.prepare('UPDATE maintenance SET purging = 1 WHERE id = 1'),
    // The count is the delete's own predicate, read inside the transaction: nothing outside can
    // slip between the row and the delete.
    env.DB.prepare(
      `INSERT INTO audit (project_id, actor_sub, action, page_id, revision_id, from_level, to_level, detail_json)
       VALUES (NULL, ?, 'audit_purge', NULL, NULL, NULL, NULL, json_set(?, '$.deleted', (SELECT count(*) FROM audit WHERE at < ?)))`,
    ).bind(retentionActor.sub, JSON.stringify({ days, cutoff }), cutoff),
    env.DB.prepare(PURGE_AUDIT_SQL).bind(cutoff),
    env.DB.prepare('UPDATE maintenance SET purging = 0 WHERE id = 1'),
  ]);
  // The row's own id, as the operator import reads its revisions'; the read-back is by that id,
  // so a concurrent run's row is never mistaken for this one's.
  const written = await env.DB.prepare('SELECT detail_json FROM audit WHERE id = ?')
    .bind(row.meta.last_row_id)
    .first<{ detail_json: string }>();
  if (!written) throw new Error('the audit_purge row is missing after the purge');
  return { cutoff, deleted: (JSON.parse(written.detail_json) as { deleted: number }).deleted };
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
