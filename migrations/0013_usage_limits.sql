-- Free-plan usage accounting.
--
-- One row per workspace, period and metric. `period` is a UTC day (YYYY-MM-DD)
-- for traffic, emails and AI calls; the counters are claimed with a conditional
-- upsert, so two concurrent requests cannot both take the last unit of a quota.
-- The platform-wide kill switch sums the same table, which keeps a single source
-- of truth for "how much of the free tier has this deployment used today".

CREATE TABLE usage_counters (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('requests', 'writes', 'reads', 'r2_bytes', 'ai_calls', 'emails')),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, period, metric)
);

-- The kill switch reads every workspace's row for one day; this index keeps that
-- scan off the primary key's workspace prefix.
CREATE INDEX usage_counters_period ON usage_counters(period, metric);

-- Avatars are stored in R2 but never had a row to charge them against; this
-- column is their size, so the workspace's 500 MB covers them too and replacing
-- an avatar gives the old bytes back.
ALTER TABLE contacts ADD COLUMN avatar_bytes INTEGER NOT NULL DEFAULT 0;
