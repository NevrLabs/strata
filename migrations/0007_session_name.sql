-- The header shows who is signed in by name, not by IdP subject. Taken from the
-- ID token at sign-in (`name`, else `preferred_username`): NULL for sessions
-- created before this column, and for tokens that carry neither claim.
ALTER TABLE sessions ADD COLUMN name TEXT;
