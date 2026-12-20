-- Smoke fixtures for scripts/smoke.sh, applied to the local D1 before preview.
-- Not a migration: this never runs against a deployed database.
INSERT INTO pages (id, path, title, "order", status, source) VALUES
  (100, '/public', 'Public notes', 1, 'published', 'web'),
  (101, '/internal', 'Internal notes', 2, 'published', 'web'),
  (102, '/secret', 'Secret notes', 3, 'published', 'web'),
  (103, '/flip', 'Flip', 4, 'published', 'web');

-- Stored pages are served under /docs/, so that is how a body links to one (§3).
INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name) VALUES
  (100, 100, NULL, '# Public notes

The needle is here. A [link to internal](/docs/internal) and a [link to nothing](/docs/nothing-here).
', 'Public notes', 1, 'system', 'Strata'),
  (101, 101, NULL, '# Internal notes

Internal needle body.
', 'Internal notes', 2, 'system', 'Strata'),
  (102, 102, NULL, '# Secret notes

Secret needle body.
', 'Secret notes', 4, 'system', 'Strata'),
  (103, 103, NULL, '# Flip

This page starts at level 1.
', 'Flip', 1, 'system', 'Strata');

UPDATE pages SET head_revision_id = 100, published_revision_id = 100 WHERE id = 100;
UPDATE pages SET head_revision_id = 101, published_revision_id = 101 WHERE id = 101;
UPDATE pages SET head_revision_id = 102, published_revision_id = 102 WHERE id = 102;
UPDATE pages SET head_revision_id = 103, published_revision_id = 103 WHERE id = 103;

INSERT INTO attachments (id, page_id, r2_key, sniffed_type, bytes, sha256, level) VALUES
  (100, 100, 'seed/logo.png', 'image/png', 8, 'png-sha', 1),
  (101, 100, 'seed/hostile.html', 'text/html', 8, 'html-sha', 1),
  (102, 102, 'seed/secret.png', 'image/png', 8, 'secret-sha', 4);

-- N1 K2: a second project holding the same path as the root's /public and an
-- unseen /ghost-only. Its stored project is not the one its path names (L10),
-- so no read may ever surface it; the smoke's k2-projects-same-path probes it.
-- These model a row the reads must still hide (K2): the database refuses such
-- a row (0011's pages_owner_insert), so the guard is dropped for this fixture.
DROP TRIGGER IF EXISTS pages_owner_insert;
INSERT INTO projects (id, slug, source_kind) VALUES (10, 'ghost', 'github_push');

INSERT INTO pages (id, project_id, path, title, "order", status, source) VALUES
  (200, 10, '/public', 'Ghost public', 5, 'published', 'web'),
  (201, 10, '/ghost-only', 'Ghost only', 6, 'published', 'web');

INSERT INTO revisions (id, project_id, page_id, base_revision_id, body_md, title, level, author_sub, author_name) VALUES
  (200, 10, 200, NULL, '# Ghost public\n\nGhost marker body.\n', 'Ghost public', 1, 'system', 'Strata'),
  (201, 10, 201, NULL, '# Ghost only\n\nGhost marker body.\n', 'Ghost only', 1, 'system', 'Strata');

UPDATE pages SET head_revision_id = 200, published_revision_id = 200 WHERE id = 200;
UPDATE pages SET head_revision_id = 201, published_revision_id = 201 WHERE id = 201;
