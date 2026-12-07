-- Soft delete: a deleted record keeps its row (and its relationships) until it
-- is restored or purged 30 days later, so an accidental delete is recoverable.
--
-- `deleted_at` is NULL for live rows. Every read filters `deleted_at IS NULL`;
-- the trash page and its restore/hard-delete routes are the only exceptions.

ALTER TABLE contacts ADD COLUMN deleted_at INTEGER;
ALTER TABLE companies ADD COLUMN deleted_at INTEGER;
ALTER TABLE deals ADD COLUMN deleted_at INTEGER;
ALTER TABLE tasks ADD COLUMN deleted_at INTEGER;
ALTER TABLE activities ADD COLUMN deleted_at INTEGER;
ALTER TABLE files ADD COLUMN deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_contacts_deleted ON contacts (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_companies_deleted ON companies (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_deals_deleted ON deals (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_deleted ON tasks (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_activities_deleted ON activities (workspace_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_files_deleted ON files (workspace_id, deleted_at);
