-- R2 operation accounting.
--
-- R2's free allowance is charged per operation, not just per byte: 1M Class A
-- (writes, deletes) and 10M Class B (reads) a month, plus 10 GB stored. The
-- usage_counters table cannot hold these because its CHECK constraint lists the
-- daily metrics and these periods are months (YYYY-MM), so they get their own
-- table. One row per workspace, month and metric; the deployment-wide total is
-- the sum across workspaces, which is what the free allowance actually counts.

CREATE TABLE r2_ops (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('r2_writes', 'r2_reads')),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, period, metric)
);

-- The cap check sums one month across every workspace.
CREATE INDEX r2_ops_period ON r2_ops(period, metric);
