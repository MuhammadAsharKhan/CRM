-- Migration B of the multi-user design (§9): give every workspace-owned table a
-- workspace_id plus attribution columns, backfill from the legacy owner, and add
-- composite indexes with workspace_id first. `owner_sub` stays until Migration C.
--
-- SQLite cannot add a column twice, so this file is not internally re-runnable:
-- if it fails part-way, see docs/multiuser-design.md §11 (forward-fix migration).

ALTER TABLE companies ADD COLUMN workspace_id TEXT;
ALTER TABLE companies ADD COLUMN assignee_id TEXT;
ALTER TABLE companies ADD COLUMN created_by TEXT;
ALTER TABLE companies ADD COLUMN updated_by TEXT;

ALTER TABLE contacts ADD COLUMN workspace_id TEXT;
ALTER TABLE contacts ADD COLUMN assignee_id TEXT;
ALTER TABLE contacts ADD COLUMN created_by TEXT;
ALTER TABLE contacts ADD COLUMN updated_by TEXT;

ALTER TABLE deals ADD COLUMN workspace_id TEXT;
ALTER TABLE deals ADD COLUMN assignee_id TEXT;
ALTER TABLE deals ADD COLUMN created_by TEXT;
ALTER TABLE deals ADD COLUMN updated_by TEXT;

ALTER TABLE tasks ADD COLUMN workspace_id TEXT;
ALTER TABLE tasks ADD COLUMN assignee_id TEXT;
ALTER TABLE tasks ADD COLUMN created_by TEXT;
ALTER TABLE tasks ADD COLUMN updated_by TEXT;

ALTER TABLE activities ADD COLUMN workspace_id TEXT;
ALTER TABLE activities ADD COLUMN actor_id TEXT;

ALTER TABLE files ADD COLUMN workspace_id TEXT;
ALTER TABLE files ADD COLUMN uploaded_by TEXT;

ALTER TABLE idempotency_keys ADD COLUMN workspace_id TEXT;
ALTER TABLE rate_limits ADD COLUMN workspace_id TEXT;

-- Backfill the tenancy key from the legacy owner mapping.
UPDATE companies SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = companies.owner_sub) WHERE workspace_id IS NULL;
UPDATE contacts SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = contacts.owner_sub) WHERE workspace_id IS NULL;
UPDATE deals SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = deals.owner_sub) WHERE workspace_id IS NULL;
UPDATE tasks SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = tasks.owner_sub) WHERE workspace_id IS NULL;
UPDATE activities SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = activities.owner_sub) WHERE workspace_id IS NULL;
UPDATE files SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = files.owner_sub) WHERE workspace_id IS NULL;
UPDATE idempotency_keys SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = idempotency_keys.owner_sub) WHERE workspace_id IS NULL;
UPDATE rate_limits SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = rate_limits.owner_sub) WHERE workspace_id IS NULL;

-- Attribution for rows that predate it: the legacy owner is the only known actor.
UPDATE companies SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE contacts SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE deals SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE tasks SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL;
UPDATE activities SET actor_id = owner_sub WHERE actor_id IS NULL;
UPDATE files SET uploaded_by = owner_sub WHERE uploaded_by IS NULL;

-- Workspace-first indexes for every list and dashboard query.
CREATE INDEX IF NOT EXISTS companies_ws_name ON companies(workspace_id, name);
CREATE INDEX IF NOT EXISTS contacts_ws_activity ON contacts(workspace_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS deals_ws_stage_position ON deals(workspace_id, stage, position);
CREATE INDEX IF NOT EXISTS activities_ws_created ON activities(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_ws_order ON tasks(workspace_id, done_at, due_at);
CREATE INDEX IF NOT EXISTS files_ws_created ON files(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idempotency_ws ON idempotency_keys(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS rate_limits_ws ON rate_limits(workspace_id, bucket, window_start);
