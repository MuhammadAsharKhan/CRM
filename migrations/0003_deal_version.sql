-- 0003_deal_version — optimistic-concurrency token for deal ordering.
-- `position` stays a REAL ordered key; writes are ordered by (position, id).
-- The runner records this file, so ALTER TABLE without IF NOT EXISTS is safe.

ALTER TABLE deals ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
