-- 0008_finish_multiuser — Migration C of the multi-user design (§9).
--
-- 0006 and 0007 added the multi-user tables and a second tenancy column, but the
-- running Worker still wrote `owner_sub` and kept the legacy `workspaces` table
-- alive. This migration makes `workspace_id` the only tenancy key:
--
--   1. backfill any row that appeared after 0007 (same rule 0007 used),
--   2. drop the legacy owner-keyed `workspaces` table,
--   3. rename `workspace_records` to `workspaces` and give it a timezone,
--   4. rebuild every tenant table without `owner_sub`, with `workspace_id`
--      NOT NULL and foreign keys where they are safe,
--   5. recreate the indexes workspace-first.
--
-- The rebuild (rather than ALTER TABLE ... DROP COLUMN) is deliberate: SQLite
-- cannot add NOT NULL or a foreign key to an existing table, and the old
-- owner-first indexes have to disappear with the column. The runner applies
-- each file once; this file is not internally re-runnable.

-- 1a. Materialise users, workspaces and memberships for any legacy owner that
-- appeared after 0006 ran (the same rule 0006 used, so ids still match).
INSERT OR IGNORE INTO users (id, email, name, picture, status, created_at, updated_at)
SELECT owner_sub, NULL, NULL, NULL, 'active', created_at, created_at FROM workspaces;

INSERT OR IGNORE INTO workspace_records (id, name, demo_mode, record_visibility, seeded_at, created_at, legacy_owner_sub)
SELECT 'ws-' || lower(hex(owner_sub)), name, 0, 'all', seeded_at, created_at, owner_sub FROM workspaces;

INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
SELECT 'ws-' || lower(hex(w.owner_sub)), w.owner_sub, 'owner', 'active', w.created_at, w.created_at FROM workspaces w;

-- 1b. Backfill the tenancy key for rows written by the owner_sub-era Worker.
UPDATE companies SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = companies.owner_sub) WHERE workspace_id IS NULL;
UPDATE contacts SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = contacts.owner_sub) WHERE workspace_id IS NULL;
UPDATE deals SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = deals.owner_sub) WHERE workspace_id IS NULL;
UPDATE tasks SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = tasks.owner_sub) WHERE workspace_id IS NULL;
UPDATE activities SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = activities.owner_sub) WHERE workspace_id IS NULL;
UPDATE files SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = files.owner_sub) WHERE workspace_id IS NULL;
UPDATE idempotency_keys SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = idempotency_keys.owner_sub) WHERE workspace_id IS NULL;
UPDATE rate_limits SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = rate_limits.owner_sub) WHERE workspace_id IS NULL;

-- Attribution for rows that predate the attribution columns.
UPDATE companies SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE contacts SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE deals SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE tasks SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE activities SET actor_id = owner_sub WHERE actor_id IS NULL;
UPDATE files SET uploaded_by = owner_sub WHERE uploaded_by IS NULL;

-- 2. The legacy owner-keyed table is no longer read by anything.
DROP TABLE workspaces;

-- 3. `workspace_records` becomes the only workspace table.
ALTER TABLE workspace_records RENAME TO workspaces;
DROP INDEX IF EXISTS workspace_records_legacy;
-- The column now only records where the workspace came from; it is not a
-- tenancy key and is never read by request-handling code.
ALTER TABLE workspaces RENAME COLUMN legacy_owner_sub TO legacy_owner;
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_legacy_owner ON workspaces(legacy_owner);
-- Bucketing of "won this month" and the revenue chart depends on this, so it is
-- stored with the workspace rather than guessed from the server clock.
ALTER TABLE workspaces ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';

-- 4a. companies
CREATE TABLE companies_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  domain      TEXT,
  industry    TEXT,
  size        TEXT,
  location    TEXT,
  hue         INTEGER NOT NULL DEFAULT 220,
  assignee_id TEXT,
  created_by  TEXT,
  updated_by  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
INSERT INTO companies_v8 (id, workspace_id, name, domain, industry, size, location, hue, assignee_id, created_by, updated_by, created_at, updated_at)
  SELECT id, workspace_id, name, domain, industry, size, location, hue, assignee_id, created_by, updated_by, created_at, updated_at FROM companies;
DROP TABLE companies;
ALTER TABLE companies_v8 RENAME TO companies;

-- 4b. contacts
CREATE TABLE contacts_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  company_id  TEXT REFERENCES companies(id) ON DELETE SET NULL,
  first_name  TEXT NOT NULL,
  last_name   TEXT NOT NULL DEFAULT '',
  email       TEXT,
  phone       TEXT,
  title       TEXT,
  status      TEXT NOT NULL DEFAULT 'lead',
  avatar_key  TEXT,
  hue         INTEGER NOT NULL DEFAULT 220,
  last_activity_at INTEGER NOT NULL,
  assignee_id TEXT,
  created_by  TEXT,
  updated_by  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
INSERT INTO contacts_v8 (id, workspace_id, company_id, first_name, last_name, email, phone, title, status, avatar_key, hue, last_activity_at, assignee_id, created_by, updated_by, created_at, updated_at)
  SELECT id, workspace_id, company_id, first_name, last_name, email, phone, title, status, avatar_key, hue, last_activity_at, assignee_id, created_by, updated_by, created_at, updated_at FROM contacts;
DROP TABLE contacts;
ALTER TABLE contacts_v8 RENAME TO contacts;

-- 4c. deals
CREATE TABLE deals_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  company_id  TEXT REFERENCES companies(id) ON DELETE SET NULL,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  value       INTEGER NOT NULL DEFAULT 0,
  stage       TEXT NOT NULL DEFAULT 'lead',
  position    REAL NOT NULL DEFAULT 0,
  close_date  TEXT,
  version     INTEGER NOT NULL DEFAULT 0,
  assignee_id TEXT,
  created_by  TEXT,
  updated_by  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
INSERT INTO deals_v8 (id, workspace_id, title, company_id, contact_id, value, stage, position, close_date, version, assignee_id, created_by, updated_by, created_at, updated_at)
  SELECT id, workspace_id, title, company_id, contact_id, value, stage, position, close_date, version, assignee_id, created_by, updated_by, created_at, updated_at FROM deals;
DROP TABLE deals;
ALTER TABLE deals_v8 RENAME TO deals;

-- 4d. activities
CREATE TABLE activities_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  body        TEXT NOT NULL,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id     TEXT REFERENCES deals(id) ON DELETE SET NULL,
  company_id  TEXT REFERENCES companies(id) ON DELETE SET NULL,
  actor_id    TEXT,
  created_at  INTEGER NOT NULL
);
INSERT INTO activities_v8 (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
  SELECT id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at FROM activities;
DROP TABLE activities;
ALTER TABLE activities_v8 RENAME TO activities;

-- 4e. tasks
CREATE TABLE tasks_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  due_at      INTEGER,
  done_at     INTEGER,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id     TEXT REFERENCES deals(id) ON DELETE SET NULL,
  assignee_id TEXT,
  created_by  TEXT,
  updated_by  TEXT,
  created_at  INTEGER NOT NULL
);
INSERT INTO tasks_v8 (id, workspace_id, title, due_at, done_at, contact_id, deal_id, assignee_id, created_by, updated_by, created_at)
  SELECT id, workspace_id, title, due_at, done_at, contact_id, deal_id, assignee_id, created_by, updated_by, created_at FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v8 RENAME TO tasks;

-- 4f. files
CREATE TABLE files_v8 (
  id          TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  name        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  mime        TEXT NOT NULL,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id     TEXT REFERENCES deals(id) ON DELETE SET NULL,
  company_id  TEXT REFERENCES companies(id) ON DELETE SET NULL,
  uploaded_by TEXT,
  created_at  INTEGER NOT NULL
);
INSERT INTO files_v8 (id, workspace_id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at)
  SELECT id, workspace_id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at FROM files;
DROP TABLE files;
ALTER TABLE files_v8 RENAME TO files;

-- 4g. idempotency keys: scoped to the workspace, owned by the user who sent it.
CREATE TABLE idempotency_keys_v8 (
  workspace_id TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  key         TEXT NOT NULL,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
INSERT OR IGNORE INTO idempotency_keys_v8 (workspace_id, user_id, key, method, path, status, body, created_at)
  SELECT workspace_id, owner_sub, key, method, path, status, body, created_at FROM idempotency_keys;
DROP TABLE idempotency_keys;
ALTER TABLE idempotency_keys_v8 RENAME TO idempotency_keys;

-- 4h. rate limits: one window per user per bucket inside a workspace.
CREATE TABLE rate_limits_v8 (
  workspace_id TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  bucket      TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count       INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id, bucket, window_start)
);
INSERT OR IGNORE INTO rate_limits_v8 (workspace_id, user_id, bucket, window_start, count)
  SELECT workspace_id, owner_sub, bucket, window_start, count FROM rate_limits;
DROP TABLE rate_limits;
ALTER TABLE rate_limits_v8 RENAME TO rate_limits;

-- 5. Workspace-first indexes for every list and dashboard query.
CREATE INDEX IF NOT EXISTS companies_ws_name ON companies(workspace_id, name);
CREATE INDEX IF NOT EXISTS contacts_ws_activity ON contacts(workspace_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS contacts_ws_company ON contacts(workspace_id, company_id);
CREATE INDEX IF NOT EXISTS contacts_ws_name ON contacts(workspace_id, last_name, first_name);
CREATE INDEX IF NOT EXISTS contacts_ws_created ON contacts(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS deals_ws_stage_position ON deals(workspace_id, stage, position);
CREATE INDEX IF NOT EXISTS deals_ws_company ON deals(workspace_id, company_id, stage, value);
CREATE INDEX IF NOT EXISTS deals_ws_stage_close ON deals(workspace_id, stage, close_date, value);
CREATE INDEX IF NOT EXISTS activities_ws_created ON activities(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activities_ws_contact ON activities(workspace_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activities_ws_deal ON activities(workspace_id, deal_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_ws_order ON tasks(workspace_id, done_at IS NOT NULL, due_at IS NULL, due_at, created_at DESC);
CREATE INDEX IF NOT EXISTS files_ws_created ON files(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idempotency_ws ON idempotency_keys(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS rate_limits_ws ON rate_limits(workspace_id, bucket, window_start);
CREATE INDEX IF NOT EXISTS invitations_email ON invitations(email, status);
