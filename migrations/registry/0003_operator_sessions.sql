-- R2 — the control plane's operator sessions and the CLI's one-time codes
-- (design v0.8 §3.1, §3.3, L12, L14; §11 R2). The control plane has one
-- database (§3.1 543-545), so the BFF's sessions live in the registry next to
-- the CLI's codes.
--
-- `sessions` is the site's table column for column (migrations/0001_init.sql
-- with 0007_session_name.sql's `name`): src/auth/sessions.ts is reused
-- unchanged, and its INSERT names every column below.
--
-- `cli_codes` (L12, D4): one row per one-time code, keyed by sha256(code) — the
-- plaintext is never stored. The exchange spends it with one
-- `DELETE ... RETURNING` statement on every outcome. `challenge` is the CLI's
-- PKCE S256 challenge (base64url of sha256(code_verifier)); `session_id_hash`
-- is the operator session that issued it; `perms_json` the intersection the
-- bearer carries. `expires_at` is Unix epoch seconds.

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  clearance INTEGER NOT NULL,
  perms_json TEXT NOT NULL DEFAULT '[]',
  refresh_enc TEXT,
  id_token_enc TEXT,
  access_exp INTEGER NOT NULL,
  refresh_lock_until INTEGER,
  expires_at INTEGER NOT NULL,
  name TEXT
);

CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE cli_codes (
  code_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  session_id_hash TEXT NOT NULL,
  sub TEXT NOT NULL,
  perms_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- G3 (§3.2 step 4): one installed operator token per site; K15's lookup must
-- never be ambiguous (findSiteByTokenHash takes .first()).
CREATE UNIQUE INDEX sites_operator_token_sha256 ON sites (operator_token_sha256)
  WHERE operator_token_sha256 IS NOT NULL;
