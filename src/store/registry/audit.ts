/**
 * R1 — the registry's audit statement builder (design v0.8 §4.3, K12). The
 * site's `src/store/audit.ts` pattern: a module-private-shaped statement that
 * each write batches with its own change in one transaction. Append-only;
 * schema triggers in migrations/registry/0001_registry.sql refuse UPDATE and
 * DELETE. F14: the builder takes the Operator and derives `actor_sub` itself,
 * so no caller can pass a subject it was not given.
 */
import type { RegistryDb } from './db';
import type { Operator } from './types';

export interface RegistryAuditEntry {
  site_id?: number | null;
  action: string;
  status: string;
  detail_json?: unknown;
  trace_id?: string | null;
  /** R3 (B1): write the row only if this `sites` id exists — the registration batch's conditional receipts. */
  whenSiteExists?: number;
}

export function registryAudit(
  db: RegistryDb,
  operator: Operator,
  entry: RegistryAuditEntry,
): D1PreparedStatement {
  const detail =
    entry.detail_json === undefined || entry.detail_json === null
      ? null
      : typeof entry.detail_json === 'string'
        ? entry.detail_json
        : JSON.stringify(entry.detail_json);
  if (entry.whenSiteExists !== undefined) {
    return db
      .prepare(
        `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json, trace_id)
         SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sites WHERE id = ?)`,
      )
      .bind(
        operator.sub,
        entry.site_id ?? null,
        entry.action,
        entry.status,
        detail,
        entry.trace_id ?? null,
        entry.whenSiteExists,
      );
  }
  return db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json, trace_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      operator.sub,
      entry.site_id ?? null,
      entry.action,
      entry.status,
      detail,
      entry.trace_id ?? null,
    );
}
