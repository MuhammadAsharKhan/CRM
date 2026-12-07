-- 0004_idempotency — replay protection for retryable POST endpoints.
-- A row is claimed with status 0 before the handler runs and updated with the
-- real response afterwards; unclaimed or failed rows are deleted.

CREATE TABLE IF NOT EXISTS idempotency_keys (
  owner_sub TEXT NOT NULL,
  key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_sub, key)
);

CREATE INDEX IF NOT EXISTS idempotency_created ON idempotency_keys(owner_sub, created_at);
