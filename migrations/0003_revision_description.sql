-- §6 lists `description` as an editor frontmatter field but §4's table has no
-- column for it; the editor stores it on the revision like `title`.
ALTER TABLE revisions ADD COLUMN description TEXT NOT NULL DEFAULT '';
