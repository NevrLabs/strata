-- N1 — projects as namespaces (design v0.8 §4.2, §11; L6, L10).
--
-- Forward-only. The migrate→deploy window (old binary, new schema) is stated
-- in the PR body: the new columns carry defaults the old binary ignores, the
-- pause triggers fire only while the pause is set (which nothing sets until
-- the control plane does), the generation and withdrawals triggers act on the
-- old binary's writes too, the AFTER INSERT triggers on revisions and
-- attachments move a defaulted project_id to the page's project, and the
-- (path) uniqueness is replaced in this same migration. Old ON CONFLICT (path)
-- statements fail closed against the new schema (no row is written).
--
-- A2: the preflight opens the file and refuses before a table is altered. It
-- checks push rows only (branch IS NULL): a pull source's path_prefix is a
-- repository folder, not a wiki mount, so it derives no project and is stamped
-- into the root (R1 fix 1). The three triggers raise on a no-op UPDATE of
-- sync_sources (which fires them per row without changing a value). Each RAISE
-- message is a string literal: an expression there needs SQLite 3.47.0, and
-- the version D1 runs cannot be read (`sqlite_version()` is refused). To find
-- the offending rows, run the trigger's WHEN clause as a SELECT.

-- Duplicate non-empty path_prefix (after the trailing slash is dropped).
CREATE TRIGGER _preflight_0011_duplicate BEFORE UPDATE ON sync_sources
WHEN EXISTS (
  SELECT 1 FROM sync_sources
  WHERE branch IS NULL AND rtrim(path_prefix, '/') <> ''
  GROUP BY rtrim(path_prefix, '/') HAVING count(*) > 1
)
BEGIN
  SELECT RAISE(ABORT, '0011 preflight: two push sources share a path_prefix; nothing changed');
END;

-- One non-empty prefix is a path-segment prefix of another (non-overlapping).
CREATE TRIGGER _preflight_0011_overlap BEFORE UPDATE ON sync_sources
WHEN EXISTS (
  SELECT 1 FROM sync_sources a JOIN sync_sources b
    ON a.branch IS NULL AND b.branch IS NULL
   AND rtrim(a.path_prefix, '/') <> ''
   AND rtrim(b.path_prefix, '/') <> ''
   AND rtrim(a.path_prefix, '/') <> rtrim(b.path_prefix, '/')
   AND substr(rtrim(b.path_prefix, '/'), 1, length(rtrim(a.path_prefix, '/')) + 1) = rtrim(a.path_prefix, '/') || '/'
)
BEGIN
  SELECT RAISE(ABORT, '0011 preflight: one push source path_prefix is a path-segment prefix of another; nothing changed');
END;

-- A derived slug fails A1's grammar or equals the reserved slug 'root'. The
-- segment rule is the store's (`src/store/projects.ts:13`, R1 fix 7):
-- [A-Za-z0-9][A-Za-z0-9._-]* segments joined by single slashes.
CREATE TRIGGER _preflight_0011_slug BEFORE UPDATE ON sync_sources
WHEN EXISTS (
  SELECT 1 FROM sync_sources
  WHERE branch IS NULL
    AND rtrim(path_prefix, '/') <> ''
    AND (
      rtrim(path_prefix, '/') = 'root'
      OR NOT (
        rtrim(path_prefix, '/') GLOB '[A-Za-z0-9]*'
        AND NOT rtrim(path_prefix, '/') GLOB '*[^A-Za-z0-9._/-]*'
        AND NOT rtrim(path_prefix, '/') GLOB '*/[./_-]*'
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, '0011 preflight: a push source path_prefix yields a refused project slug; nothing changed');
END;

-- Fire the three triggers without altering a row.
UPDATE sync_sources SET path_prefix = path_prefix;

DROP TRIGGER _preflight_0011_duplicate;
DROP TRIGGER _preflight_0011_overlap;
DROP TRIGGER _preflight_0011_slug;

-- ---------------------------------------------------------------------------
-- The site-level tables (§4.2).
-- ---------------------------------------------------------------------------

-- The projection of the site's projects (L3). Written only by the control
-- plane through POST /_strata/admin/projects (or in process for a static site).
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  source_kind TEXT NOT NULL DEFAULT 'wysiwyg',
  push_subject TEXT,
  push_audience TEXT,
  push_token_hash TEXT,
  compiler_repo TEXT,
  compiler_path TEXT,
  registry_id,
  registry_version,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row (id = 1, A4): the site's settings, its generation and the write pause.
CREATE TABLE site (
  id INTEGER PRIMARY KEY,
  registry_site_id,
  restricted_mode TEXT NOT NULL DEFAULT 'hidden' CHECK (restricted_mode IN ('hidden', 'teaser')),
  home TEXT,
  generation INTEGER NOT NULL DEFAULT 1,
  publishing_build_id TEXT
);

-- The retention window (L6): an absent row refuses a delete as a closed one does.
CREATE TABLE maintenance (
  id INTEGER PRIMARY KEY,
  purging INTEGER NOT NULL DEFAULT 0
);

-- The durable withdrawal intent (§2.2): written by the AFTER triggers below.
CREATE TABLE withdrawals (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done')),
  keys_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at TEXT
);

-- The root project (empty prefix, A1) and one project per existing push source.
-- Pull sources (branch IS NOT NULL) keep their repository folder as path_prefix
-- and are stamped into the root project (R1 fix 1).
INSERT INTO projects (id, slug, source_kind) VALUES (1, 'root', 'wysiwyg');

INSERT INTO projects (slug, source_kind)
SELECT rtrim(path_prefix, '/'), 'github_push'
FROM sync_sources
WHERE branch IS NULL AND rtrim(path_prefix, '/') <> ''
GROUP BY rtrim(path_prefix, '/');

INSERT INTO site (id, registry_site_id, restricted_mode, home, generation, publishing_build_id)
VALUES (1, NULL, 'hidden', NULL, 1, NULL);

INSERT INTO maintenance (id, purging) VALUES (1, 0);

-- ---------------------------------------------------------------------------
-- The project dimension on the existing tables.
-- ---------------------------------------------------------------------------

ALTER TABLE pages ADD COLUMN project_id INTEGER;
ALTER TABLE revisions ADD COLUMN project_id INTEGER;
ALTER TABLE attachments ADD COLUMN project_id INTEGER;
ALTER TABLE sync_sources ADD COLUMN project_id INTEGER;
ALTER TABLE audit ADD COLUMN project_id INTEGER;

-- L10: the longest matching prefix (the root project catches the rest).
UPDATE pages SET project_id = COALESCE((
  SELECT pr.id FROM projects pr
  WHERE pr.slug <> 'root'
    AND (pages.path = '/' || pr.slug OR substr(pages.path, 1, length(pr.slug) + 2) = '/' || pr.slug || '/')
  ORDER BY length(pr.slug) DESC LIMIT 1
), 1);

-- A push source's project is the one its path_prefix names; a pull source and
-- an empty prefix join the root.
UPDATE sync_sources SET project_id = COALESCE((
  SELECT pr.id FROM projects pr
  WHERE sync_sources.branch IS NULL
    AND pr.slug <> 'root'
    AND rtrim(sync_sources.path_prefix, '/') = pr.slug
), 1);

UPDATE revisions SET project_id = COALESCE((
  SELECT p.project_id FROM pages p WHERE p.id = revisions.page_id
), 1);

UPDATE attachments SET project_id = COALESCE((
  SELECT p.project_id FROM pages p WHERE p.id = attachments.page_id
), 1);

-- Audit rows linked to a page take its project; site-level rows carry none.
-- The append-only trigger is lifted for the one backfill, then restored.
DROP TRIGGER audit_no_update;
UPDATE audit SET project_id = (
  SELECT p.project_id FROM pages p WHERE p.id = audit.page_id
) WHERE page_id IS NOT NULL;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

-- L6: the window clause on audit_no_delete (an absent maintenance row is not 1).
DROP TRIGGER audit_no_delete;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
WHEN (SELECT purging FROM maintenance) IS NOT 1
BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

CREATE TRIGGER maintenance_no_delete BEFORE DELETE ON maintenance
BEGIN
  SELECT RAISE(ABORT, 'the maintenance row is permanent');
END;

-- Rebuild the four content tables with project_id NOT NULL, the project FKs
-- and the project-leading unique constraints. The default is the root
-- project's id (1): the test seeds rely on it, and no deployed binary can
-- misuse it — the old binary's save batches fail at prepare against the new
-- schema and it has no upload route; the new binary names the column on
-- every insert. The two *_project_insert triggers below are a net for any
-- other writer: a row that omitted the project is moved to its page's, not
-- left in root where no read would find it. The children detach themselves
-- during the swap (the 0008 pattern): each FK column flips negative, the
-- copy restores its abs, and the old tables drop with no unresolved
-- violation.
PRAGMA defer_foreign_keys = ON;

UPDATE pages SET sync_source_id = -sync_source_id WHERE sync_source_id IS NOT NULL;
UPDATE revisions
  SET page_id = -page_id,
      base_revision_id = CASE WHEN base_revision_id IS NULL THEN NULL ELSE -base_revision_id END;
UPDATE attachments SET page_id = -page_id;

CREATE TABLE pages_stage AS
SELECT id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha,
       CASE WHEN sync_source_id IS NULL THEN NULL ELSE abs(sync_source_id) END AS sync_source_id,
       head_revision_id, published_revision_id, updated_at
FROM pages;

CREATE TABLE revisions_stage AS
SELECT id, project_id, abs(page_id) AS page_id,
       CASE WHEN base_revision_id IS NULL THEN NULL ELSE abs(base_revision_id) END AS base_revision_id,
       body_md, title, level, author_sub, author_name, created_at, description, "order"
FROM revisions;

CREATE TABLE attachments_stage AS
SELECT id, project_id, abs(page_id) AS page_id, r2_key, sniffed_type, bytes, sha256, level, created_at
FROM attachments;

CREATE TABLE sync_sources_stage AS
SELECT id, project_id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq,
       push_token_hash, allow_empty
FROM sync_sources;

DROP TABLE attachments;
DROP TABLE revisions;
DROP TABLE pages;
DROP TABLE sync_sources;

CREATE TABLE sync_sources (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects (id),
  repo TEXT,
  branch TEXT,
  glob TEXT NOT NULL DEFAULT '**/*.md',
  path_prefix TEXT NOT NULL DEFAULT '',
  last_applied_sha TEXT,
  cursor TEXT,
  last_run_seq INTEGER NOT NULL DEFAULT 0,
  -- Only the SHA-256 hex of a push token is ever stored.
  push_token_hash TEXT,
  allow_empty INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pages (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects (id),
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  "order" INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'repo')),
  origin_repo TEXT,
  origin_path TEXT,
  origin_blob_sha TEXT,
  sync_source_id INTEGER REFERENCES sync_sources (id),
  head_revision_id INTEGER,
  published_revision_id INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, path)
);

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects (id),
  page_id INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  base_revision_id INTEGER REFERENCES revisions (id),
  body_md TEXT NOT NULL,
  title TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level >= 1),
  author_sub TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  description TEXT NOT NULL DEFAULT '',
  "order" INTEGER,
  UNIQUE (project_id, page_id, base_revision_id),
  CHECK (length(CAST(body_md AS BLOB)) <= 1048576)
);

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects (id),
  page_id INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL UNIQUE,
  sniffed_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO sync_sources (id, project_id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq, push_token_hash, allow_empty)
SELECT id, project_id, repo, branch, glob, path_prefix, last_applied_sha, cursor, last_run_seq, push_token_hash, allow_empty
FROM sync_sources_stage;

INSERT INTO pages (id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha, sync_source_id, head_revision_id, published_revision_id, updated_at)
SELECT id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha, sync_source_id, head_revision_id, published_revision_id, updated_at
FROM pages_stage;

INSERT INTO revisions (id, project_id, page_id, base_revision_id, body_md, title, level, author_sub, author_name, created_at, description, "order")
SELECT id, project_id, page_id, base_revision_id, body_md, title, level, author_sub, author_name, created_at, description, "order"
FROM revisions_stage ORDER BY id;

INSERT INTO attachments (id, project_id, page_id, r2_key, sniffed_type, bytes, sha256, level, created_at)
SELECT id, project_id, page_id, r2_key, sniffed_type, bytes, sha256, level, created_at
FROM attachments_stage;

DROP TABLE pages_stage;
DROP TABLE revisions_stage;
DROP TABLE attachments_stage;
DROP TABLE sync_sources_stage;

CREATE INDEX pages_published ON pages (project_id, status, published_revision_id);
CREATE INDEX pages_path ON pages (path);
CREATE INDEX revisions_page ON revisions (project_id, page_id, id);
CREATE INDEX attachments_page ON attachments (project_id, page_id);

CREATE UNIQUE INDEX sync_sources_pull ON sync_sources (project_id, repo, branch, path_prefix);
CREATE UNIQUE INDEX sync_sources_push_token ON sync_sources (project_id, push_token_hash);
-- R1 fix 5: `pushSourceByToken` looks up the hash alone and the hash must stay
-- globally unique (NULLs are distinct, so revoked rows do not collide).
CREATE UNIQUE INDEX sync_sources_push_token_hash ON sync_sources (push_token_hash);
CREATE UNIQUE INDEX sync_sources_push_live
  ON sync_sources (project_id, repo, path_prefix) WHERE branch IS NULL AND push_token_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- The pause, generation and withdrawals triggers (§4.2, K20).
-- SQLite fires triggers in reverse creation order: the withdrawals triggers
-- are created first so the generation triggers fire before them and a
-- withdrawal row carries the generation the change produced.
-- ---------------------------------------------------------------------------

-- F2 (R1 fix 5): the old binary's INSERT for revisions/attachments omits
-- project_id and takes the default root (1). The AFTER INSERT trigger moves the
-- row to its page's project so reads (r.project_id = p.project_id) still find it
-- in the window. Created before the generation triggers so they fire after them:
-- a wrong-project insert bumps no generation on its own, and the corrective
-- UPDATE fires the attachments generation update exactly once.
CREATE TRIGGER revisions_project_insert AFTER INSERT ON revisions
WHEN NEW.project_id <> (SELECT project_id FROM pages WHERE id = NEW.page_id)
BEGIN
  UPDATE revisions SET project_id = (SELECT project_id FROM pages WHERE id = NEW.page_id) WHERE id = NEW.id;
END;

CREATE TRIGGER attachments_project_insert AFTER INSERT ON attachments
WHEN NEW.project_id <> (SELECT project_id FROM pages WHERE id = NEW.page_id)
BEGIN
  UPDATE attachments SET project_id = (SELECT project_id FROM pages WHERE id = NEW.page_id) WHERE id = NEW.id;
END;

-- Withdrawals: a public page that stops being public, or an attachment of a
-- published page that stops being public. Keys: the served HTML path, its .md
-- twin and the page's attachment objects.
CREATE TRIGGER withdrawals_pages_update AFTER UPDATE ON pages
WHEN (
  OLD.status = 'published' AND OLD.published_revision_id IS NOT NULL
  AND COALESCE((
    SELECT r.level FROM revisions r
    WHERE r.id = OLD.published_revision_id AND r.project_id = OLD.project_id
  ), 99) <= 1
) AND NOT (
  NEW.status = 'published' AND NEW.published_revision_id IS NOT NULL
  AND COALESCE((
    SELECT r.level FROM revisions r
    WHERE r.id = NEW.published_revision_id AND r.project_id = NEW.project_id
  ), 99) <= 1
)
BEGIN
  INSERT INTO withdrawals (page_id, generation, state, keys_json)
  SELECT OLD.id, COALESCE((SELECT generation FROM site WHERE id = 1), 1), 'pending',
    (SELECT json_group_array(k) FROM (
      SELECT CASE WHEN OLD.path = '/' THEN '/docs/' ELSE '/docs' || OLD.path END AS k
      UNION ALL SELECT CASE WHEN OLD.path = '/' THEN '/docs/index.md' ELSE '/docs' || OLD.path || '.md' END
      UNION ALL SELECT a.r2_key FROM attachments a WHERE a.page_id = OLD.id AND a.project_id = OLD.project_id
    ));
END;

CREATE TRIGGER withdrawals_pages_delete BEFORE DELETE ON pages
WHEN (
  OLD.status = 'published' AND OLD.published_revision_id IS NOT NULL
  AND COALESCE((
    SELECT r.level FROM revisions r
    WHERE r.id = OLD.published_revision_id AND r.project_id = OLD.project_id
  ), 99) <= 1
)
BEGIN
  INSERT INTO withdrawals (page_id, generation, state, keys_json)
  SELECT OLD.id, COALESCE((SELECT generation FROM site WHERE id = 1), 1) + 1, 'pending',
    (SELECT json_group_array(k) FROM (
      SELECT CASE WHEN OLD.path = '/' THEN '/docs/' ELSE '/docs' || OLD.path END AS k
      UNION ALL SELECT CASE WHEN OLD.path = '/' THEN '/docs/index.md' ELSE '/docs' || OLD.path || '.md' END
      UNION ALL SELECT a.r2_key FROM attachments a WHERE a.page_id = OLD.id AND a.project_id = OLD.project_id
    ));
END;

-- (R1 fix 8: `withdrawals_revisions_update` removed — revisions are immutable
-- and have no update caller; the 0001 comment states the invariant.)

CREATE TRIGGER withdrawals_attachments_update AFTER UPDATE ON attachments
WHEN OLD.level <= 1 AND NEW.level > 1
  AND EXISTS (
    SELECT 1 FROM pages p
    WHERE p.id = NEW.page_id AND p.project_id = NEW.project_id AND p.status = 'published'
  )
BEGIN
  INSERT INTO withdrawals (page_id, generation, state, keys_json)
  SELECT p.id, COALESCE((SELECT generation FROM site WHERE id = 1), 1), 'pending',
    (SELECT json_group_array(k) FROM (
      SELECT CASE WHEN p.path = '/' THEN '/docs/' ELSE '/docs' || p.path END AS k
      UNION ALL SELECT CASE WHEN p.path = '/' THEN '/docs/index.md' ELSE '/docs' || p.path || '.md' END
      UNION ALL SELECT a.r2_key FROM attachments a WHERE a.page_id = p.id AND a.project_id = p.project_id
    ))
  FROM pages p
  WHERE p.id = NEW.page_id AND p.project_id = NEW.project_id;
END;

CREATE TRIGGER withdrawals_attachments_delete AFTER DELETE ON attachments
WHEN OLD.level <= 1
  AND EXISTS (
    SELECT 1 FROM pages p
    WHERE p.id = OLD.page_id AND p.project_id = OLD.project_id AND p.status = 'published'
  )
  -- The page's own BEFORE DELETE trigger already wrote the row with every
  -- attachment key; a cascade delete of the child must not write a second.
  -- Match this key in the pending row, not just the page id: a recycled page id
  -- must not suppress a new page's withdrawal.
  AND NOT EXISTS (
    SELECT 1 FROM withdrawals w, json_each(w.keys_json) k
    WHERE w.page_id = OLD.page_id AND w.state = 'pending' AND k.value = OLD.r2_key
  )
BEGIN
  INSERT INTO withdrawals (page_id, generation, state, keys_json)
  SELECT p.id, COALESCE((SELECT generation FROM site WHERE id = 1), 1), 'pending',
    (SELECT json_group_array(k) FROM (
      SELECT CASE WHEN p.path = '/' THEN '/docs/' ELSE '/docs' || p.path END AS k
      UNION ALL SELECT CASE WHEN p.path = '/' THEN '/docs/index.md' ELSE '/docs' || p.path || '.md' END
      UNION ALL SELECT a.r2_key FROM attachments a WHERE a.page_id = p.id AND a.project_id = p.project_id
      UNION ALL SELECT OLD.r2_key
    ))
  FROM pages p
  WHERE p.id = OLD.page_id AND p.project_id = OLD.project_id;
END;

-- Generation: bumped by projection-visible changes alone (§4.2, K20).
CREATE TRIGGER pages_generation_insert AFTER INSERT ON pages
WHEN NEW.status = 'published' AND NEW.published_revision_id IS NOT NULL
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

-- A change is projection-visible only if the old or the new state is published:
-- archiving a never-published draft moves nothing a reader could have seen.
CREATE TRIGGER pages_generation_update AFTER UPDATE ON pages
WHEN (OLD.status = 'published' OR NEW.status = 'published')
  AND (
    OLD.status <> NEW.status
    OR OLD.published_revision_id IS NOT NEW.published_revision_id
    OR OLD.path <> NEW.path
    OR OLD.project_id <> NEW.project_id
    OR (NEW.status = 'published' AND (OLD.title <> NEW.title OR OLD."order" <> NEW."order"))
  )
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

CREATE TRIGGER pages_generation_delete AFTER DELETE ON pages
WHEN OLD.status = 'published' AND OLD.published_revision_id IS NOT NULL
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

-- (R1 fix 8: `revisions_generation_update` removed — revisions are immutable.)

CREATE TRIGGER attachments_generation_insert AFTER INSERT ON attachments
WHEN EXISTS (
  SELECT 1 FROM pages p
  WHERE p.id = NEW.page_id AND p.project_id = NEW.project_id AND p.status = 'published'
)
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

CREATE TRIGGER attachments_generation_update AFTER UPDATE ON attachments
WHEN (OLD.level <> NEW.level OR OLD.r2_key <> NEW.r2_key OR OLD.page_id <> NEW.page_id OR OLD.project_id <> NEW.project_id)
  AND (
    EXISTS (SELECT 1 FROM pages p WHERE p.id = OLD.page_id AND p.project_id = OLD.project_id AND p.status = 'published')
    OR EXISTS (SELECT 1 FROM pages p WHERE p.id = NEW.page_id AND p.project_id = NEW.project_id AND p.status = 'published')
  )
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

CREATE TRIGGER attachments_generation_delete AFTER DELETE ON attachments
WHEN EXISTS (
  SELECT 1 FROM pages p
  WHERE p.id = OLD.page_id AND p.project_id = OLD.project_id AND p.status = 'published'
)
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

-- (R1 fix 8: `sync_sources_generation_*` removed — a source row is not
-- projection-visible content; only the content tables bump the generation.)

-- The write pause (L18, K20): BEFORE triggers on every content table, on
-- INSERT, UPDATE and DELETE, firing only while publishing_build_id is set.
-- Never sessions or audit.
CREATE TRIGGER pages_pause_insert BEFORE INSERT ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER pages_pause_update BEFORE UPDATE ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER pages_pause_delete BEFORE DELETE ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

CREATE TRIGGER revisions_pause_insert BEFORE INSERT ON revisions
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER revisions_pause_update BEFORE UPDATE ON revisions
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER revisions_pause_delete BEFORE DELETE ON revisions
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

CREATE TRIGGER attachments_pause_insert BEFORE INSERT ON attachments
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER attachments_pause_update BEFORE UPDATE ON attachments
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER attachments_pause_delete BEFORE DELETE ON attachments
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

CREATE TRIGGER sync_sources_pause_insert BEFORE INSERT ON sync_sources
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER sync_sources_pause_update BEFORE UPDATE ON sync_sources
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER sync_sources_pause_delete BEFORE DELETE ON sync_sources
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

CREATE TRIGGER projects_pause_insert BEFORE INSERT ON projects
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER projects_pause_update BEFORE UPDATE ON projects
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER projects_pause_delete BEFORE DELETE ON projects
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

-- L10 as an invariant of the database, not a lookup before a write: the
-- project is a function of the path (the same longest-prefix rule the reads
-- use, `src/store/projects.ts:58`). The store's capture check runs before its
-- batch, so a concurrent content write could otherwise land between the two.
-- A page cannot be written under a project its path does not name, and a
-- new or renamed project cannot take a path that already has pages, nor be
-- renamed away from its own. The reads still hide a row whose stored project
-- is not its path's (K2); this migration stamps every existing page by path,
-- so none can exist after it. The fixtures that model one drop the first
-- trigger.
CREATE TRIGGER pages_owner_insert BEFORE INSERT ON pages
WHEN NEW.project_id IS NOT NULL
 AND NEW.project_id IS NOT (
   SELECT pr.id FROM projects pr
   WHERE pr.slug = 'root'
      OR NEW.path = '/' || pr.slug
      OR substr(NEW.path, 1, length(pr.slug) + 2) = '/' || pr.slug || '/'
   ORDER BY (pr.slug = 'root'), length(pr.slug) DESC LIMIT 1
 )
BEGIN
  SELECT RAISE(ABORT, 'strata: the path belongs to another project');
END;

CREATE TRIGGER pages_owner_update BEFORE UPDATE OF path, project_id ON pages
WHEN NEW.project_id IS NOT NULL
 AND NEW.project_id IS NOT (
   SELECT pr.id FROM projects pr
   WHERE pr.slug = 'root'
      OR NEW.path = '/' || pr.slug
      OR substr(NEW.path, 1, length(pr.slug) + 2) = '/' || pr.slug || '/'
   ORDER BY (pr.slug = 'root'), length(pr.slug) DESC LIMIT 1
 )
BEGIN
  SELECT RAISE(ABORT, 'strata: the path belongs to another project');
END;

CREATE TRIGGER projects_no_capture_insert BEFORE INSERT ON projects
WHEN NEW.slug <> 'root'
 AND NOT EXISTS (SELECT 1 FROM projects pr WHERE pr.slug = NEW.slug)
 AND EXISTS (
   SELECT 1 FROM pages
   WHERE path = '/' || NEW.slug
      OR substr(path, 1, length(NEW.slug) + 2) = '/' || NEW.slug || '/'
 )
BEGIN
  SELECT RAISE(ABORT, 'strata: a new project cannot take a path that already has pages');
END;

CREATE TRIGGER projects_no_capture_update BEFORE UPDATE OF slug ON projects
WHEN NEW.slug <> OLD.slug
 AND (
   (NEW.slug <> 'root' AND EXISTS (
     SELECT 1 FROM pages
     WHERE (path = '/' || NEW.slug OR substr(path, 1, length(NEW.slug) + 2) = '/' || NEW.slug || '/')
       AND project_id <> NEW.id
   ))
   -- A project that owns pages cannot be renamed away from them either: by the
   -- invariant its pages sit under its slug, so a new slug would orphan them.
   OR EXISTS (SELECT 1 FROM pages WHERE project_id = OLD.id)
 )
BEGIN
  SELECT RAISE(ABORT, 'strata: a project cannot be renamed onto pages, or away from its own');
END;
