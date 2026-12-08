-- Strata schema. Ids are integer rowids; no virtual tables (search is LIKE).
CREATE TABLE pages (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  "order" INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'repo')),
  origin_repo TEXT,
  origin_path TEXT,
  origin_blob_sha TEXT,
  head_revision_id INTEGER,
  published_revision_id INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX pages_published ON pages (status, published_revision_id);

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  base_revision_id INTEGER REFERENCES revisions (id),
  body_md TEXT NOT NULL,
  title TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level >= 1),
  author_sub TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Never changed once written; a body over 1 MB is rejected, never truncated.
  UNIQUE (page_id, base_revision_id),
  CHECK (length(CAST(body_md AS BLOB)) <= 1048576)
);

CREATE INDEX revisions_page ON revisions (page_id, id);

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL UNIQUE,
  sniffed_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX attachments_page ON attachments (page_id);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  clearance INTEGER NOT NULL,
  perms_json TEXT NOT NULL DEFAULT '[]',
  refresh_enc TEXT,
  id_token_enc TEXT,
  access_exp INTEGER NOT NULL,
  refresh_lock_until INTEGER,
  expires_at INTEGER NOT NULL
);

CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_sub TEXT NOT NULL,
  action TEXT NOT NULL,
  page_id INTEGER,
  revision_id INTEGER,
  from_level INTEGER,
  to_level INTEGER,
  detail_json TEXT
);

CREATE INDEX audit_at ON audit (at);

-- Append-only: no update or delete path (K12).
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

CREATE TABLE sync_sources (
  id INTEGER PRIMARY KEY,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  glob TEXT NOT NULL DEFAULT '**/*.md',
  path_prefix TEXT NOT NULL DEFAULT '',
  last_applied_sha TEXT,
  cursor TEXT,
  UNIQUE (repo, branch, path_prefix)
);
