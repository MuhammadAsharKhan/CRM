-- 0005_rate_limits — fixed-window counters for the API rate limiter.
-- One row per (owner, bucket, window); the limiter upserts and reads `count` in
-- a single statement, so concurrent requests cannot all slip under the limit.

CREATE TABLE IF NOT EXISTS rate_limits (
  owner_sub TEXT NOT NULL,
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (owner_sub, bucket, window_start)
);

CREATE INDEX IF NOT EXISTS rate_limits_window ON rate_limits(window_start);
