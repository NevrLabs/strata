-- R1/F11 — owner decision O17 (2026-12-22, after R1 #74): the lease is per
-- site. §4.1's table said `id = 1 (one row)` for the installation while §2.2
-- and K20 say "the site's lease"; a live lease on one site must not delay
-- another site's activation, withdrawal or rollback.
--
-- `site_id INTEGER PRIMARY KEY` is the row's key and its scoped unique index
-- (a rowid alias needs no second index). `0001_registry.sql` is immutable, so
-- this is a new numbered file that rebuilds the table.
--
-- The carried row — the installation's one lease, when held — belongs to
-- site 1, the first site (O14). A registry that holds a lease row but no site
-- 1 fails this migration on the foreign key and rolls back: fail closed,
-- never a lease for an unknown site.
CREATE TABLE site_lease_next (
  site_id INTEGER PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  holder TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, probe INTEGER
);

INSERT INTO site_lease_next (site_id, holder, epoch, expires_at)
  SELECT 1, holder, epoch, expires_at FROM site_lease WHERE id = 1;

DROP TABLE site_lease;

ALTER TABLE site_lease_next RENAME TO site_lease;
