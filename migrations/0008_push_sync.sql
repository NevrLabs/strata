-- Push sync (P7): a push source is created by an operator and carries only a
-- token hash — no repo to read. `repo` and `branch` were NOT NULL labels for
-- the cron pull (P4); they become nullable so a push source needs neither
-- (a push source keeps its operator's name label in `repo`).
-- SQLite cannot relax a column in place, so the table is rebuilt. Rows keep
-- their ids. Dropping a parent table that `pages` still references trips the
-- FK at commit even under `defer_foreign_keys` (the DROP's implicit DELETE
-- counts as an unresolved violation), so the children are detached for the
-- swap and re-attached to the same ids afterwards.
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
  push_token_hash TEXT
);

INSERT INTO sync_sources_push (id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq)
  SELECT id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq FROM sync_sources;

CREATE TEMP TABLE pages_detached AS
  SELECT id AS page_id, sync_source_id AS source_id FROM pages WHERE sync_source_id IS NOT NULL;
UPDATE pages SET sync_source_id = NULL;

DROP TABLE sync_sources;
ALTER TABLE sync_sources_push RENAME TO sync_sources;

UPDATE pages
   SET sync_source_id = (SELECT source_id FROM pages_detached WHERE page_id = pages.id)
 WHERE id IN (SELECT page_id FROM pages_detached);
DROP TABLE pages_detached;

-- The pull's uniqueness (same repo, branch and prefix is one source), rebuilt.
CREATE UNIQUE INDEX sync_sources_pull ON sync_sources (repo, branch, path_prefix);
CREATE UNIQUE INDEX sync_sources_push_token ON sync_sources (push_token_hash);
