-- One level-1 page so a fresh deploy shows something.
INSERT INTO pages (id, path, title, "order", status, source)
VALUES (1, '/', 'Welcome', 0, 'published', 'web');

INSERT INTO revisions (id, page_id, base_revision_id, body_md, title, level, author_sub, author_name)
VALUES (
  1,
  1,
  NULL,
  '# Welcome

This page is served from **D1** by Strata and rendered through Starlight.

- Stored in D1, so a save goes live without a rebuild
- Every page carries a classification level
',
  'Welcome',
  1,
  'system',
  'Strata'
);

UPDATE pages
SET head_revision_id = 1, published_revision_id = 1
WHERE id = 1;
