-- Migration A of the multi-user design (docs/multiuser-design.md §9).
-- Purely additive: the legacy `workspaces` table and every owner_sub column stay
-- untouched so the running Worker keeps working until Migration C.

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,          -- identity-provider subject (legacy: owner_sub)
  email       TEXT,
  name        TEXT,
  picture     TEXT,
  status      TEXT NOT NULL DEFAULT 'active',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL;

-- Named `workspace_records` on purpose: `workspaces` is still keyed by owner_sub
-- and renames to this table only in Migration C.
CREATE TABLE IF NOT EXISTS workspace_records (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  demo_mode         INTEGER NOT NULL DEFAULT 0,
  record_visibility TEXT NOT NULL DEFAULT 'all',
  seeded_at         INTEGER,
  created_at        INTEGER NOT NULL,
  legacy_owner_sub  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_records_legacy ON workspace_records(legacy_owner_sub);

CREATE TABLE IF NOT EXISTS memberships (
  workspace_id TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'member',
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id, status);

CREATE TABLE IF NOT EXISTS invitations (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email        TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'member',
  token_hash   TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL DEFAULT 'pending',
  expires_at   INTEGER NOT NULL,
  invited_by   TEXT NOT NULL,
  accepted_by  TEXT,
  created_at   INTEGER NOT NULL,
  accepted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS invitations_workspace ON invitations(workspace_id, status);

CREATE TABLE IF NOT EXISTS audit_events (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id     TEXT,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  metadata     TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_workspace ON audit_events(workspace_id, created_at DESC);

-- Backfill: one user, one workspace and one owner membership per legacy owner.
-- Ids are derived from owner_sub so the statements can be re-run safely.
INSERT OR IGNORE INTO users (id, email, name, picture, status, created_at, updated_at)
SELECT owner_sub, NULL, NULL, NULL, 'active', created_at, created_at FROM workspaces;

INSERT OR IGNORE INTO workspace_records (id, name, demo_mode, record_visibility, seeded_at, created_at, legacy_owner_sub)
SELECT 'ws-' || lower(hex(owner_sub)), name, 0, 'all', seeded_at, created_at, owner_sub FROM workspaces;

INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
SELECT 'ws-' || lower(hex(w.owner_sub)), w.owner_sub, 'owner', 'active', w.created_at, w.created_at FROM workspaces w;
