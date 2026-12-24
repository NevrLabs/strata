-- C1 fix round 2 — K14 on the compile path (design v0.8 §8.2, K14, §4.2).
--
-- The compile ingest needs its own owner: a page written by a project's
-- compiler is `source = 'compiler'`, so a compile never overwrites a `web`
-- page or a `repo` page (and a sync never overwrites a compiled page). The
-- site's `pages.source` CHECK gains `'compiler'`; SQLite cannot alter a CHECK,
-- so this rebuilds `pages` with the 0011 pattern, preserving every row, id,
-- index and trigger. The pages triggers are dropped before `DROP TABLE pages`
-- (its implicit DELETE would fire them); revisions/attachments are detached
-- by flipping their FK ids negative, and restored while `pages` is empty, so
-- the generation trigger does not bump on the restore (0011's insert order).
PRAGMA defer_foreign_keys = ON;

DROP TRIGGER IF EXISTS withdrawals_pages_update;
DROP TRIGGER IF EXISTS withdrawals_pages_delete;
DROP TRIGGER IF EXISTS pages_generation_insert;
DROP TRIGGER IF EXISTS pages_generation_update;
DROP TRIGGER IF EXISTS pages_generation_delete;
DROP TRIGGER IF EXISTS pages_pause_insert;
DROP TRIGGER IF EXISTS pages_pause_update;
DROP TRIGGER IF EXISTS pages_pause_delete;
DROP TRIGGER IF EXISTS pages_owner_insert;
DROP TRIGGER IF EXISTS pages_owner_update;
DROP TRIGGER IF EXISTS attachments_generation_update;

UPDATE revisions
  SET page_id = -page_id,
      base_revision_id = CASE WHEN base_revision_id IS NULL THEN NULL ELSE -base_revision_id END;
UPDATE attachments SET page_id = -page_id;

CREATE TABLE pages_stage AS
SELECT id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha,
       sync_source_id, head_revision_id, published_revision_id, updated_at
FROM pages;

DROP TABLE pages;

CREATE TABLE pages (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects (id),
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  "order" INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'repo', 'compiler')),
  origin_repo TEXT,
  origin_path TEXT,
  origin_blob_sha TEXT,
  sync_source_id INTEGER REFERENCES sync_sources (id),
  head_revision_id INTEGER,
  published_revision_id INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, path)
);

UPDATE revisions
  SET page_id = abs(page_id),
      base_revision_id = CASE WHEN base_revision_id IS NULL THEN NULL ELSE abs(base_revision_id) END;
UPDATE attachments SET page_id = abs(page_id);

INSERT INTO pages (id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha,
  sync_source_id, head_revision_id, published_revision_id, updated_at)
SELECT id, project_id, path, title, "order", status, source, origin_repo, origin_path, origin_blob_sha,
  sync_source_id, head_revision_id, published_revision_id, updated_at
FROM pages_stage;

DROP TABLE pages_stage;

CREATE INDEX pages_published ON pages (project_id, status, published_revision_id);
CREATE INDEX pages_path ON pages (path);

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

CREATE TRIGGER pages_generation_insert AFTER INSERT ON pages
WHEN NEW.status = 'published' AND NEW.published_revision_id IS NOT NULL
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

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

CREATE TRIGGER attachments_generation_update AFTER UPDATE ON attachments
WHEN (OLD.level <> NEW.level OR OLD.r2_key <> NEW.r2_key OR OLD.page_id <> NEW.page_id OR OLD.project_id <> NEW.project_id)
  AND (
    EXISTS (SELECT 1 FROM pages p WHERE p.id = OLD.page_id AND p.project_id = OLD.project_id AND p.status = 'published')
    OR EXISTS (SELECT 1 FROM pages p WHERE p.id = NEW.page_id AND p.project_id = NEW.project_id AND p.status = 'published')
  )
BEGIN
  UPDATE site SET generation = generation + 1 WHERE id = 1;
END;

CREATE TRIGGER pages_pause_insert BEFORE INSERT ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER pages_pause_update BEFORE UPDATE ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;
CREATE TRIGGER pages_pause_delete BEFORE DELETE ON pages
WHEN (SELECT publishing_build_id FROM site WHERE id = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'strata: writes are paused for a publishing build'); END;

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
