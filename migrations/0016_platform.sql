-- Platform control plane: who may operate the deployment, the lifecycle status
-- of each workspace, and the deployment-wide kill switch.
--
-- Nothing here stores customer content. `platform_admins` is a control-plane
-- role only: it unlocks /api/platform/*, never a tenant route, and the rows
-- there are written by bootstrapping from SUPERADMIN_EMAILS, never by an API.

-- audit_events was created with a mandatory workspace_id; a control-plane action
-- belongs to no workspace, so the table is rebuilt with a nullable column. SQLite
-- cannot drop a NOT NULL constraint in place, and no row is lost.
CREATE TABLE IF NOT EXISTS audit_events_platform ( 
  id           TEXT PRIMARY KEY,
  workspace_id TEXT,
  actor_id     TEXT,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  metadata     TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
INSERT INTO audit_events_platform (id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at)
  SELECT id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_platform RENAME TO audit_events;
CREATE INDEX IF NOT EXISTS audit_events_workspace ON audit_events(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_control_plane ON audit_events(created_at DESC) WHERE workspace_id IS NULL;

CREATE TABLE IF NOT EXISTS platform_admins (
  user_id TEXT PRIMARY KEY,
  email TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_platform_admins_active ON platform_admins (revoked_at);

-- A suspended workspace keeps every row; requireWorkspace refuses its requests
-- with 403 workspace_suspended until an operator unsuspends it.
ALTER TABLE workspaces ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'suspended', 'archived'));

-- Deployment-wide switches (currently only the kill switch). One row per key.
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
