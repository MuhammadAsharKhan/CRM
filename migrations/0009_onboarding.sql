-- Onboarding state.
--
-- A workspace is created and seeded the first time someone signs in, but they
-- still have to name it, pick a timezone and decide whether to keep the sample
-- data. `onboarded_at` records that they finished that step; NULL means the app
-- should show /onboarding instead of the dashboard.
--
-- Existing workspaces are treated as already onboarded: they were created before
-- this flow existed, so sending their owners through it would be wrong.

ALTER TABLE workspaces ADD COLUMN onboarded_at INTEGER;

UPDATE workspaces SET onboarded_at = COALESCE(seeded_at, created_at) WHERE onboarded_at IS NULL;
