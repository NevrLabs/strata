-- Git sync in (P4): a synced page's frontmatter description (design §6).
-- The v0.5 data model lists `description` as a frontmatter field but stores no
-- column for it; this adds the storage sync writes.
ALTER TABLE pages ADD COLUMN description TEXT NOT NULL DEFAULT '';
