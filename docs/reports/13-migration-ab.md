# Report 13 — Master Prompt 2, Step 2: backup, migrations A/B and verification

Date: 2026-11-14 · Status: **done** — backup taken, `0006`/`0007` applied to the local database, verification **25/25 PASS** with zero data loss, suite still 54/54.

Decisions used (confirmed before implementation): hosted OIDC identity, members may delete only records they created/are assigned, invite links copied from the UI, one workspace per user in v1 — recorded in `docs/decisions.md` D-014.

## 1. Backup (taken before anything was applied)

`node scripts/backup-before-migration.mjs` → `backups/2026-11-14T19-58-24-334Z-local/`:

| Artifact | Contents |
| --- | --- |
| `d1.sql` | Full SQL export (schema + data) |
| `manifest.json` | Row counts, workspace rows, schema version, files rows |

Counts at backup time: **workspaces 1, companies 10, contacts 22, deals 26, activities 39, tasks 10, files 0**, schema version 5.

`--remote` mode is implemented (D1 export + `wrangler r2 object list`) but was **not run** — it needs deployed credentials, and nothing was deployed in this step. `backups/` is gitignored (it contains data); the evidence lives locally.

## 2. Migrations

| File | What it does | Applied |
| --- | --- | --- |
| `0006_multiuser_foundation.sql` | `users`, `workspace_records`, `memberships`, `invitations`, `audit_events` + indexes; one user, one workspace (`ws-` + hex of the legacy owner) and one owner membership per legacy `owner_sub`; `INSERT OR IGNORE` so a re-run is harmless | **PASS** |
| `0007_workspace_scope.sql` | `workspace_id`, `assignee_id`, `created_by`/`updated_by` on companies/contacts/deals/tasks; `workspace_id`/`actor_id` on activities; `workspace_id`/`uploaded_by` on files; `workspace_id` on `idempotency_keys` and `rate_limits`; backfill from the mapping; eight workspace-first indexes | **PASS** |

`npm run migrate` → `▶ 0006… ▶ 0007… Applied 2 migration(s); 7 total (local)`. `owner_sub` and the legacy `workspaces` table are untouched, so the running Worker keeps serving (proved by the test suite below).

`SCHEMA_VERSION` deliberately stays **5**: these migrations are additive, and the version bump belongs to Migration C together with the code that stops using `owner_sub`.

## 3. Verification — `scripts/verify-workspace-migration.mjs`

Snapshot before migration (owner shape) → apply → verify (workspace shape). **25/25 PASS**, exit 0. Report saved to `docs/reports/verification/2026-11-14T20-01-06-589Z-workspace-migration.md` (+ `.json`).

| Group | Checks | Result |
| --- | --- | --- |
| Workspace mapping | 1 legacy owner → 1 workspace | PASS |
| Per-workspace metrics vs baseline | 10 metrics (companies, contacts, deals, activities, tasks, files, pipeline, open deals, won this month, tasks due) | PASS — all equal (`pipeline 507800`) |
| Orphaned tenancy keys | 6 tables, `workspace_id IS NULL` | PASS — 0 |
| Relationship integrity | deals→company/contact, tasks→contact/deal, files→contact/deal, activities→contact/deal stay inside one workspace | PASS — 8/8, 0 violations |
| Membership sanity | every workspace has an owner, every membership points at a user, no active membership for a deactivated user | PASS — 3/3 |
| Totals unchanged | 6 tables before vs after | PASS — 10/22/26/39/10/0 |
| R2 comparison | requires `--r2-list` | SKIP (no remote bucket in this step; `files` is empty locally) |

**Negative test:** a tampered baseline (deals +1, companies +5) produced **23/25 with exit 1**, naming both mismatches — the script fails loudly rather than reporting success. Evidence: `docs/reports/verification/2026-11-14T20-02-15-863Z-workspace-migration.md`.

## 4. Regression checks

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | **0 errors** |
| Build | `npm run build` | **PASS** |
| Full suite against the migrated database | `npm test` | **54/54 PASS**, exit 0 |
| Migration tests updated for 7 migrations | `tests/migration.test.mjs` — versions `[1…7]`, `Applied 7 migration(s)`, new tables asserted | **PASS** |

The 54 tests run the *pre-Step-3* Worker (still `owner_sub`-scoped) against the migrated schema, which is exactly the compatibility the staged plan depends on.

## 5. Known limitations

- **Writes made by the current build leave `workspace_id` NULL.** The Worker does not write the column until Steps 3–4. `node scripts/verify-workspace-migration.mjs backfill` repairs them idempotently; the verifier fails loudly if they are not repaired before Migration C.
- **`0007` is not internally re-runnable** — SQLite cannot `ADD COLUMN IF NOT EXISTS`. If it fails part-way, the fix is a forward-fix migration (design §11), not a re-run.
- **No R2 object comparison locally** (Miniflare has no listing command); the remote path exists but was not exercised.
- **Remote backup/migration not run** — nothing is deployed from this step.
- **`SCHEMA_VERSION` still 5**, so the app cannot yet detect a half-applied Step 2 in production; Migration C is the version gate.

## 6. Files changed

`migrations/0006_multiuser_foundation.sql`, `migrations/0007_workspace_scope.sql`,
`scripts/backup-before-migration.mjs`, `scripts/verify-workspace-migration.mjs`,
`tests/migration.test.mjs`, `package.json` (`backup`, `verify:migration`), `.gitignore`, `docs/decisions.md` (D-014), `docs/multiuser-design.md` (§14 decisions), `documentation.md` (§6), this report, `docs/reports/verification/*`.

## 7. Rollback

- **0006 only:** `DROP TABLE audit_events; DROP TABLE invitations; DROP TABLE memberships; DROP TABLE workspace_records; DELETE FROM users;` — no CRM data is touched.
- **0006 + 0007:** the previous Worker ignores the new columns; to remove them, rebuild the six tables without them (or restore `backups/…/d1.sql`) — `owner_sub` is intact, so a restore loses nothing that was written after the backup except new rows.
- **Migration C (not shipped):** no in-place rollback; restore from backup plus the matching Worker deployment (design §11).

## Next step (awaiting permission)

Prompt 2, Step 3 — identity seam + `requireWorkspace`: resolve the active workspace server-side from membership, refuse client-supplied workspace ids, and prove it with tests before Step 4's permissions.
