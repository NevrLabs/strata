-- Push sync (P7): a push source is created by an operator and carries only a
-- token hash — no repo to read. `repo` and `branch` were NOT NULL labels for
-- the cron pull (P4); they become nullable so a push source needs neither
-- (a push source keeps its operator's name label in `repo`).
-- SQLite cannot relax a column in place, so the table is rebuilt. Rows keep
-- their ids. `pages` carries a FK on this table, and dropping a parent table
-- that children still reference would leave unresolved violations that fail
-- the transaction at commit — and D1 allows no temp table to hold a mapping
-- across the swap (SQLITE_AUTH). So the children detach themselves: each
-- `sync_source_id` flips negative for the swap, which preserves its own
-- mapping, and the restore flips it back onto the rebuilt table (same ids),
-- resolving the deferred violations the way D1's foreign-key docs describe.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE sync_sources_push (
  id INTEGER PRIMARY KEY,
  repo TEXT,
  branch TEXT,
  glob TEXT NOT NULL DEFAULT '**/*.md',
  path_prefix TEXT NOT NULL DEFAULT '',
  last_applied_sha TEXT,
  cursor TEXT,
  last_run_seq INTEGER NOT NULL DEFAULT 0,
  -- Only the SHA-256 hex of a push token is ever stored. NULLs are distinct in
  -- a unique index, so every source can be revoked and stay revoked.
  push_token_hash TEXT,
  -- An operator's switch: an empty push archives every page of the source, so
  -- the client's own `allowEmpty` means nothing unless this is set (R-P7 M4).
  allow_empty INTEGER NOT NULL DEFAULT 0
);

INSERT INTO sync_sources_push (id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq)
  SELECT id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq FROM sync_sources;

UPDATE pages SET sync_source_id = -sync_source_id;

DROP TABLE sync_sources;
ALTER TABLE sync_sources_push RENAME TO sync_sources;

UPDATE pages SET sync_source_id = -sync_source_id WHERE sync_source_id < 0;

-- The pull's uniqueness (same repo, branch and prefix is one source), rebuilt.
CREATE UNIQUE INDEX sync_sources_pull ON sync_sources (repo, branch, path_prefix);
CREATE UNIQUE INDEX sync_sources_push_token ON sync_sources (push_token_hash);
-- One live push source per name and prefix (the pull's index cannot do it:
-- `branch IS NULL` makes every tuple distinct). A revoked row frees its key, so
-- re-creating a revoked source re-keys that row and its pages stay owned.
CREATE UNIQUE INDEX sync_sources_push_live
  ON sync_sources (repo, path_prefix) WHERE branch IS NULL AND push_token_hash IS NOT NULL;
