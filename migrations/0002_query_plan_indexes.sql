-- 0002_query_plan_indexes — indexes justified by docs/query-plans.md.
--
-- Each index below corresponds to a query whose plan was measured on 10k
-- companies / 50k contacts / 20k deals / 50k tasks / 200k activities.
-- Indexes that would only shave milliseconds were deliberately not added.

-- Q2: "contacts sorted by name" scanned 50k rows and sorted them.
CREATE INDEX IF NOT EXISTS contacts_owner_name
  ON contacts(owner_sub, last_name, first_name);

-- Q6: the companies list ran two correlated deal scans per company (886 ms).
-- Covers count(*) by (owner_sub, company_id, stage) and sum(value) without
-- touching the table.
CREATE INDEX IF NOT EXISTS deals_owner_company
  ON deals(owner_sub, company_id, stage, value);

-- Q19: "new contacts in the last 30 days" scanned all contacts.
CREATE INDEX IF NOT EXISTS contacts_owner_created
  ON contacts(owner_sub, created_at);

-- Q14/Q16: won-revenue ranges filtered close_date after the stage range.
-- value is included so stage/value aggregates can run from the index.
CREATE INDEX IF NOT EXISTS deals_owner_stage_close
  ON deals(owner_sub, stage, close_date, value);

-- Q9: the task list orders by `done_at IS NOT NULL, due_at IS NULL, due_at,
-- created_at DESC`. Indexing those exact expressions keeps the list in index
-- order (462 ms → 4 ms); a plain (owner_sub, done_at, due_at) index cannot serve
-- that ORDER BY. Measured, not assumed.
CREATE INDEX IF NOT EXISTS tasks_owner_order
  ON tasks(owner_sub, done_at IS NOT NULL, due_at IS NULL, due_at, created_at DESC);
