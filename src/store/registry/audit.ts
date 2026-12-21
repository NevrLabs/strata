/**
 * R1 — the registry's audit statement builder (design v0.8 §4.3, K12). The
 * site's `src/store/audit.ts` pattern: a module-private-shaped statement that
 * each write batches with its own change in one transaction. Append-only;
 * schema triggers in migrations/registry/0001_registry.sql refuse UPDATE and
 * DELETE.
 */
import type { RegistryDb } from './db';

export interface RegistryAuditEntry {
  actor_sub: string | null;
  site_id?: number | null;
  action: string;
  status: string;
  detail_json?: unknown;
  trace_id?: string | null;
}

export function registryAudit(db: RegistryDb, entry: RegistryAuditEntry): D1PreparedStatement {
  const detail =
    entry.detail_json === undefined || entry.detail_json === null
      ? null
      : typeof entry.detail_json === 'string'
        ? entry.detail_json
        : JSON.stringify(entry.detail_json);
  return db
    .prepare(
      `INSERT INTO registry_audit (actor_sub, site_id, action, status, detail_json, trace_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      entry.actor_sub,
      entry.site_id ?? null,
      entry.action,
      entry.status,
      detail,
      entry.trace_id ?? null,
    );
}
