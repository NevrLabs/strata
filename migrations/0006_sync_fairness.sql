-- Sync fairness (R2-P4 N3): the cron runs the least recently run source first,
-- so a source that spends the tick's fetch budget cannot starve the ones behind
-- it. A sequence, not a timestamp, so two sources never tie.
ALTER TABLE sync_sources ADD COLUMN last_run_seq INTEGER NOT NULL DEFAULT 0;
