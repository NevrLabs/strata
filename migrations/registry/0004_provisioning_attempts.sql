-- R3 — the provisioning attempt claim (design v0.8 §3.2, §4.1; K12, K16).
--
-- One row per claimed site id, written before any file exists: the primary
-- key serialises allocation (a concurrent claim on the same id fails on the
-- UNIQUE key and retries at the next free id), `trace_id` names the attempt
-- and every audit row it writes, and `created_dir` records whether this
-- attempt created the site tree — cleanup only ever removes a tree an attempt
-- recorded creating, and `data_ref` is the directory it recorded. `state`
-- moves provisioning -> cleaning -> failed | complete: the cleanup is claimed
-- atomically (`cleaning`) before the filesystem work so a late registration is
-- refused, and a stale provisioning or cleaning row is reconciled on the next
-- attempt (never when `sites` holds the id). The `sites` row itself is still
-- written last (§3.2, with `provisioned_at`).
CREATE TABLE provision_attempts (
  id INTEGER PRIMARY KEY,
  trace_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('provisioning', 'cleaning', 'complete', 'failed')),
  created_dir INTEGER NOT NULL DEFAULT 0 CHECK (created_dir IN (0, 1)),
  data_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
