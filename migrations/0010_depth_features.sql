-- Depth features: custom fields, multiple pipelines, web-to-lead forms.
--
-- Everything is workspace-scoped. Deal `stage` stays the stage key (so existing
-- queries, indexes and the board keep working); `pipeline_id` says which
-- pipeline that key belongs to, and `pipeline_stages` carries its label,
-- probability and colour.

-- 1. Custom fields -------------------------------------------------------------

ALTER TABLE contacts ADD COLUMN custom_data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE companies ADD COLUMN custom_data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE deals ADD COLUMN custom_data TEXT NOT NULL DEFAULT '{}';

CREATE TABLE custom_fields (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('contact', 'company', 'deal')),
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text', 'number', 'date', 'select', 'multiselect', 'boolean')),
  options TEXT NOT NULL DEFAULT '[]',
  required INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX custom_fields_key ON custom_fields(workspace_id, entity_type, key);
CREATE INDEX custom_fields_ws ON custom_fields(workspace_id, entity_type, position);

-- 2. Pipelines -----------------------------------------------------------------

CREATE TABLE pipelines (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX pipelines_ws ON pipelines(workspace_id, position);

CREATE TABLE pipeline_stages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  probability INTEGER NOT NULL DEFAULT 0 CHECK (probability BETWEEN 0 AND 100),
  position INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  UNIQUE (pipeline_id, key)
);

CREATE INDEX pipeline_stages_pipeline ON pipeline_stages(pipeline_id, position);

ALTER TABLE deals ADD COLUMN pipeline_id TEXT;
CREATE INDEX deals_pipeline ON deals(workspace_id, pipeline_id, stage, position);

-- Every existing workspace gets a default pipeline that reproduces the stages
-- the app shipped with, so no deal is ever without a pipeline.
INSERT INTO pipelines (id, workspace_id, name, is_default, position, created_at, updated_at)
SELECT 'pipe-' || w.id, w.id, 'Sales pipeline', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM workspaces w;

WITH stages(key, label, probability, position, color) AS (
  VALUES
    ('lead', 'Lead', 10, 0, '#94a3b8'),
    ('qualified', 'Qualified', 30, 1, '#60a5fa'),
    ('proposal', 'Proposal', 55, 2, '#a78bfa'),
    ('negotiation', 'Negotiation', 75, 3, '#fbbf24'),
    ('won', 'Won', 100, 4, '#34d399'),
    ('lost', 'Lost', 0, 5, '#f87171')
)
INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, key, label, probability, position, color)
SELECT 'ps-' || w.id || '-' || s.key, w.id, 'pipe-' || w.id, s.key, s.label, s.probability, s.position, s.color
FROM workspaces w, stages s;

UPDATE deals SET pipeline_id = 'pipe-' || workspace_id WHERE pipeline_id IS NULL;

-- 3. Web-to-lead forms ---------------------------------------------------------

CREATE TABLE lead_forms (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '[]',
  redirect_url TEXT,
  honeypot TEXT NOT NULL DEFAULT 'company_website',
  active INTEGER NOT NULL DEFAULT 1,
  -- When set, a submission also opens a deal in the default pipeline.
  create_deal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The slug is the only way a public request names a workspace, so it is unique
-- across the whole database.
CREATE UNIQUE INDEX lead_forms_slug ON lead_forms(slug);
CREATE INDEX lead_forms_ws ON lead_forms(workspace_id, created_at);

CREATE TABLE lead_form_submissions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL REFERENCES lead_forms(id) ON DELETE CASCADE,
  contact_id TEXT,
  deal_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'accepted',
  created_at INTEGER NOT NULL
);

CREATE INDEX lead_form_submissions_ws ON lead_form_submissions(workspace_id, created_at);
