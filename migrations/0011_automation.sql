-- Automation: email templates, cadences/sequences, deal rotting, notifications.
--
-- Every table is workspace-scoped like the rest of the schema. The cron jobs in
-- src/worker/scheduled.ts only ever read these tables and write batched updates,
-- so a run costs a bounded number of D1 writes regardless of workspace size.

-- 1. Deal health ---------------------------------------------------------------

ALTER TABLE workspaces ADD COLUMN rot_days INTEGER NOT NULL DEFAULT 14;
ALTER TABLE deals ADD COLUMN next_step TEXT;
ALTER TABLE deals ADD COLUMN next_step_at INTEGER;
-- Set by the daily job; NULL means "not flagged". Any new activity clears it,
-- which is what makes the job safe to re-run.
ALTER TABLE deals ADD COLUMN rot_flagged_at INTEGER;

-- Inbound/outbound direction on an email activity: an inbound one stops cadences.
ALTER TABLE activities ADD COLUMN direction TEXT;

-- 2. Email templates -----------------------------------------------------------

CREATE TABLE email_templates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX email_templates_ws ON email_templates(workspace_id, name);

-- 3. Sequences (cadences) ------------------------------------------------------

CREATE TABLE sequences (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX sequences_ws ON sequences(workspace_id, name);

CREATE TABLE sequence_steps (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  delay_days INTEGER NOT NULL DEFAULT 0,
  template_id TEXT REFERENCES email_templates(id) ON DELETE SET NULL,
  create_task INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX sequence_steps_position ON sequence_steps(sequence_id, position);

CREATE TABLE sequence_enrollments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sequence_id TEXT NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
  current_step INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'stopped')),
  stopped_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The 15-minute job walks this index: due, active enrollments only.
CREATE INDEX sequence_enrollments_due ON sequence_enrollments(status, next_run_at);
CREATE INDEX sequence_enrollments_contact ON sequence_enrollments(workspace_id, contact_id);
-- One live enrollment per contact per sequence; re-enrolling is a no-op.
CREATE UNIQUE INDEX sequence_enrollments_live ON sequence_enrollments(sequence_id, contact_id) WHERE status = 'active';

-- 4. Notifications -------------------------------------------------------------

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX notifications_inbox ON notifications(workspace_id, user_id, created_at DESC);
