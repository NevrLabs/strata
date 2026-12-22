-- R1 — the registry database (design v0.8 §4.1, §3.3, L4, L14; §11 R1).
--
-- One registry per installation; the control plane is its only reader and
-- writer (src/store/registry/). The registry is never bound to a site's
-- Worker (L3). Migrations under migrations/registry/ are numbered and
-- append-only like the site's (design §4).
--
-- Column for column §4.1's tables, with the enumerations as CHECK constraints.
-- The mcp_* tables are C3's 0002_mcp.sql.

-- §4.1 sites: one wiki install; the host host (runtime/target) and the site's
-- runtime settings. `operator_token_sha256` verifies the site's operator token
-- (L2, K15); the plaintext lives only sealed in `secrets`.
CREATE TABLE sites (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  domain TEXT,
  runtime TEXT NOT NULL CHECK (runtime IN ('cloudflare', 'bun')),
  target TEXT NOT NULL DEFAULT 'auto' CHECK (target IN ('auto', 's3', 'cloudflare', 'docker')),
  repo TEXT,
  push_subject TEXT,
  push_audience TEXT,
  home TEXT NOT NULL DEFAULT 'docs' CHECK (home IN ('docs', 'site')),
  restricted_mode TEXT NOT NULL DEFAULT 'hidden' CHECK (restricted_mode IN ('hidden', 'teaser')),
  db_ref TEXT,
  files_ref TEXT,
  oidc_issuer TEXT,
  oidc_client_ref TEXT,
  operator_token_sha256 TEXT,
  provisioned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- §4.1 projects: a site's namespaces (L10, L3). `version` is copied onto the
-- site's projection as `registry_version`.
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('github_push', 'github_pull', 'upload', 'wysiwyg', 'compiler')),
  compiler_repo TEXT,
  compiler_path TEXT,
  compiler_commit TEXT,
  compiler_sha256 TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (site_id, slug)
);

CREATE INDEX projects_site ON projects (site_id);

-- L10 (F5): a site's non-root project prefixes are unique and non-overlapping;
-- the site store's substr rule (migrations/0011_projects.sql) in both
-- directions, with the same root: the reserved slug `root` (N1's ROOT_SLUG,
-- the empty prefix) is exempt, so `project.configure` re-projects the registry's
-- rows onto the site's without a mapping. The store refuses the empty slug.
CREATE TRIGGER registry_projects_no_overlap_insert BEFORE INSERT ON projects
WHEN NEW.slug <> 'root' AND EXISTS (
  SELECT 1 FROM projects p
  WHERE p.site_id = NEW.site_id AND p.slug <> 'root'
    AND (substr(NEW.slug, 1, length(p.slug) + 1) = p.slug || '/'
      OR substr(p.slug, 1, length(NEW.slug) + 1) = NEW.slug || '/')
)
BEGIN
  SELECT RAISE(ABORT, 'registry: project prefixes must not overlap');
END;

CREATE TRIGGER registry_projects_no_overlap_update BEFORE UPDATE OF slug, site_id ON projects
WHEN NEW.slug <> 'root' AND EXISTS (
  SELECT 1 FROM projects p
  WHERE p.site_id = NEW.site_id AND p.id <> OLD.id AND p.slug <> 'root'
    AND (substr(NEW.slug, 1, length(p.slug) + 1) = p.slug || '/'
      OR substr(p.slug, 1, length(NEW.slug) + 1) = NEW.slug || '/')
)
BEGIN
  SELECT RAISE(ABORT, 'registry: project prefixes must not overlap');
END;

-- §4.1 sources: one per project in v0.8 (F10); mirrors what the dashboard shows.
CREATE TABLE sources (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  repo TEXT,
  ref TEXT,
  glob TEXT,
  path_prefix TEXT,
  push_subject TEXT,
  push_audience TEXT,
  credential_id INTEGER REFERENCES secrets (id) ON DELETE SET NULL,
  last_ingest_at TEXT,
  last_commit TEXT
);

CREATE UNIQUE INDEX sources_project ON sources (project_id);

-- §4.1 builds: the build state of record (O7). `generation` is static builds
-- only (NULL for a server build, §2.2); `log_tail` is bounded and redacted.
CREATE TABLE builds (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ingest', 'site', 'deploy')),
  trigger TEXT NOT NULL CHECK (trigger IN ('push', 'pull', 'manual', 'publish', 'upload', 'code_commit')),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued', 'running', 'staged', 'switching', 'active', 'failed', 'refused', 'stale'
  )),
  generation INTEGER,
  source_commit TEXT,
  compiler_commit TEXT,
  compiler_sha256 TEXT,
  runner_version TEXT,
  runner TEXT NOT NULL DEFAULT 'local' CHECK (runner IN ('local', 'hosted')),
  mode TEXT NOT NULL CHECK (mode IN ('static', 'server')),
  log_tail TEXT,
  error_category TEXT,
  receipt_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX builds_site_state ON builds (site_id, state);

-- §4.1 deploys: a deploy's record is written switching before the switch and
-- finalised active or failed after it; a withdrawal follows pending -> active
-- -> done. `actor_sub` is who acted; `lease_epoch` is the lease epoch the
-- holder wrote under (§4.1, K20).
CREATE TABLE deploys (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  build_id INTEGER REFERENCES builds (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('deploy', 'withdrawal')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'switching', 'active', 'done', 'failed')),
  target TEXT,
  artifact_sha256 TEXT,
  version_id TEXT,
  actor_sub TEXT,
  lease_epoch INTEGER,
  receipt_json TEXT,
  activated_at TEXT,
  rolled_back_at TEXT
);

CREATE INDEX deploys_site ON deploys (site_id);

-- §4.1 site_lease: one row (id = 1), the compare-and-set serialising an
-- activation, a withdrawal and a rollback on both runtimes, with a fencing
-- epoch. `expires_at` is Unix epoch seconds (ASSUMPTION: §4.1 names no
-- representation; an integer total order makes the slot's `< ?` exact).
CREATE TABLE site_lease (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- §4.1 secrets: sealed (L4); no plaintext column. `kind` are §3.3's
-- registry-held kinds — `session` is never registry-held (603).
CREATE TABLE secrets (
  id INTEGER PRIMARY KEY,
  site_id INTEGER REFERENCES sites (id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'cloudflare_operator', 'site_operator', 'oidc_client', 'github_pull', 'github_write'
  )),
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  rotated_at TEXT,
  revoked_at TEXT,
  -- G1: a github_pull credential belongs to one project, never site-wide.
  CHECK (kind <> 'github_pull' OR project_id IS NOT NULL)
);

CREATE INDEX secrets_site ON secrets (site_id);
CREATE INDEX secrets_project ON secrets (project_id);

-- F1 (review 1 b, §3.2/K22, §3.3): one live credential per site for the three
-- site-wide kinds, and one live pull credential per source; revoked rows are
-- kept and do not count.
CREATE UNIQUE INDEX secrets_one_per_site ON secrets (site_id, kind)
  WHERE site_id IS NOT NULL
    AND kind IN ('site_operator', 'oidc_client', 'github_write')
    AND revoked_at IS NULL;
CREATE UNIQUE INDEX secrets_one_pull_per_project ON secrets (project_id, kind)
  WHERE kind = 'github_pull' AND revoked_at IS NULL;

-- §4.1 operators: control-plane permissions (L5). Seeding is R2's.
CREATE TABLE operators (
  sub TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  perms_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- §4.1 registry_audit: the control plane's own audit table (§4.3). `site_id`
-- is a log reference, not a foreign key: an audit row outlives a site row and
-- the append-only trigger refuses any ON DELETE UPDATE.
CREATE TABLE registry_audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_sub TEXT,
  site_id INTEGER,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  detail_json TEXT,
  trace_id TEXT
);

CREATE INDEX registry_audit_at ON registry_audit (at);

-- Append-only (K12, design §4.1): the same two triggers as the site's audit.
CREATE TRIGGER registry_audit_no_update BEFORE UPDATE ON registry_audit BEGIN
  SELECT RAISE(ABORT, 'registry_audit is append-only');
END;

CREATE TRIGGER registry_audit_no_delete BEFORE DELETE ON registry_audit BEGIN
  SELECT RAISE(ABORT, 'registry_audit is append-only');
END;

-- F17: an explicit duplicate id is refused before insert. With recursive
-- triggers off, SQLite's REPLACE deletes the conflicting row without firing
-- the BEFORE DELETE trigger above; this BEFORE INSERT trigger sees the
-- duplicate NEW.id and refuses it, and the K12 guard refuses REPLACE in source.
CREATE TRIGGER registry_audit_no_replace BEFORE INSERT ON registry_audit
WHEN EXISTS (SELECT 1 FROM registry_audit WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'registry_audit is append-only');
END;

-- §4.1 maintenance: the retention window's one row (L6). The migration
-- inserts it and a trigger refuses its deletion; the triggers that read it
-- are C3's.
CREATE TABLE maintenance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  purging INTEGER NOT NULL DEFAULT 0
);

INSERT INTO maintenance (id, purging) VALUES (1, 0);

CREATE TRIGGER maintenance_no_delete BEFORE DELETE ON maintenance BEGIN
  SELECT RAISE(ABORT, 'the maintenance row is permanent');
END;

-- F17: the row keeps its id; a moved id is refused as well as a second row.
CREATE TRIGGER maintenance_no_update BEFORE UPDATE OF id ON maintenance BEGIN
  SELECT RAISE(ABORT, 'the maintenance row id is permanent');
END;
