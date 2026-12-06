-- Differentiators: forecast goals, audit indexes, public share links, webhooks
-- with a retry queue, and the Workers AI daily counter.
--
-- Every table is workspace-scoped like the rest of the schema. `audit_events`
-- already exists (0006); this migration only adds the actor index it now needs.

-- 1. Goals --------------------------------------------------------------------

CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (period IN ('month', 'quarter')),
  metric TEXT NOT NULL CHECK (metric IN ('revenue', 'deals_won')),
  target INTEGER NOT NULL,
  -- NULL is a workspace goal; a row per person is a personal target.
  user_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One goal per period/metric/person: setting it again updates the target.
CREATE UNIQUE INDEX goals_scope ON goals(workspace_id, period, metric, COALESCE(user_id, ''));

-- 2. Audit log ----------------------------------------------------------------

CREATE INDEX IF NOT EXISTS audit_events_actor ON audit_events(workspace_id, actor_id, created_at DESC);

-- 3. Public share links -------------------------------------------------------

CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('deal', 'company')),
  entity_id TEXT NOT NULL,
  -- Only the hash is stored; the token itself lives in the URL that was copied.
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_by TEXT,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX share_links_ws ON share_links(workspace_id, created_at DESC);

-- 4. Webhooks ----------------------------------------------------------------

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  secret TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX webhooks_ws ON webhooks(workspace_id, created_at DESC);

-- One row per delivery attempt: the cron claims due rows, so a retried run of the
-- job cannot send the same attempt twice.
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);

-- 5. Workers AI usage --------------------------------------------------------

CREATE TABLE ai_usage (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day)
);
