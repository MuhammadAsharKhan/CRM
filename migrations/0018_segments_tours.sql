-- Saved segments (a named set of list filters) and first-run tour dismissals.
--
-- A segment stores the filter values the list already accepts, never SQL: the
-- server maps known keys onto the same query builder the list uses, so a saved
-- filter cannot inject a predicate.

CREATE TABLE IF NOT EXISTS saved_segments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT,
  entity TEXT NOT NULL CHECK (entity IN ('contacts', 'companies', 'deals', 'tasks')),
  name TEXT NOT NULL,
  filter_json TEXT NOT NULL,
  is_shared INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_saved_segments_workspace ON saved_segments (workspace_id, entity);

-- One row per person who finished or dismissed the product tour. The tour never
-- shows again for that person in that workspace.
CREATE TABLE IF NOT EXISTS user_tours (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tour TEXT NOT NULL,
  dismissed_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id, tour)
);
