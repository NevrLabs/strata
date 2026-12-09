-- Git sync in (P4): a synced page belongs to exactly one sync source (design
-- §6). Several sources may share a repo (other branch or `path_prefix`), so
-- ownership is per source row, never per repo: without it one source archives
-- and takes over another's pages.
ALTER TABLE pages ADD COLUMN sync_source_id INTEGER REFERENCES sync_sources (id);
