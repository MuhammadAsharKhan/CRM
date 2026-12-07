# Runbook

Operational procedures for the deployed Trellis Worker: incident response,
backup and restore, and rolling a migration back. Written for one operator who
has just been paged and needs the next command.

Resources: Worker `crm`, D1 `crm` (binding `DB`), R2 `crm-files` (binding
`FILES`), KV `PUBLIC_JWK_CACHE_KV`, origin `$APP_ORIGIN` (the URL
`wrangler deploy` prints for your account).
`/platform` is the aggregate control plane; `/api/health` is unauthenticated.

```bash
npx wrangler tail                                    # live logs (JSON per line)
curl -s "$APP_ORIGIN/api/health" | jq
npx wrangler deployments list                        # what is live
npx wrangler d1 execute crm --remote --command "SELECT MAX(version) FROM schema_migrations"
npx wrangler d1 export crm --remote --output "backups/crm-$(date -u +%Y%m%d-%H%M).sql"
```

## 0. First five minutes

1. **Stop the bleeding, not the evidence.** Do not delete data to "reset".
   Reversible brakes, fastest first:
   - Suspend one tenant: `/platform` → Workspaces → row → Suspend. Its next
     request answers `403 workspace_suspended`; data is untouched and the action
     is audited.
   - Pause expensive work deployment-wide: `/platform` → Settings → kill switch.
     AI drafts, imports and email answer `503 service_busy` with `Retry-After`
     until 00:00 UTC; reads and writes keep working.
   - Take everything offline: `npx wrangler deployments rollback` to the previous
     version, or unpublish in the Cloudflare dashboard (does not delete data).
2. Note the time, what you saw and what you changed. Ask the reporter for the
   `X-Request-Id` from their browser's network tab; every log line carries it with
   `instanceId` and `appVersion`.
3. `GET /api/health` tells you which binding is missing or `degraded`, and whether
   the schema is behind (`migration_required`) before you dig further.
4. When in doubt, take a D1 export **before** any repair.

## 1. Credential or account compromise

**Signals:** an unexpected deploy, an unknown API token, `/platform` audit rows
you did not perform, traffic from unexpected places.

1. Rotate the Cloudflare API token used by Wrangler: `npx wrangler logout`, create
   a new scoped token, `npx wrangler login`, update the `CLOUDFLARE_API_TOKEN`
   repository secret.
2. Rotate provider secrets (each one is independent):
   ```bash
   npx wrangler secret put BREVO_API_KEY
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put ERROR_REPORT_WEBHOOK
   ```
3. If a superadmin account is compromised: remove its address from
   `SUPERADMIN_EMAILS` **and** delete its row from `platform_admins`
   (`npx wrangler d1 execute crm --remote --command "DELETE FROM platform_admins WHERE user_id = '…'"`),
   then redeploy so the bootstrap cannot re-add it. Audit rows keep the old
   actor's email even after removal, which is deliberate.
4. Redeploy from a clean checkout (`npm ci` or `bun install --frozen-lockfile`,
   `npm run build && npx wrangler deploy`) so any tampered Worker code is
   replaced, then review `/platform` → Audit for the last 50 platform actions.
5. Revoke sessions by rotating the Firebase project's web API key only if the key
   itself leaked; ID tokens are short-lived (1 h). Removing a membership takes
   effect on the member's next request.

## 2. Accidental deletion of records

**Signals:** a user reports a missing contact or deal; a workspace reset ran by
mistake; `DELETE /api/workspace` was called.

1. Soft-deleted records are recoverable for 30 days from `/trash` (owner/admin):
   restore puts the row and its links back. Check there first.
2. If the trash does not hold it, stop writes (suspend the workspace), export what
   is left, and restore from the newest nightly artifact
   (`.github/workflows/backup.yml`, kept 30 days) or your own `backups/` copy.
3. Restore into a **new** database first, verify, then either copy the missing
   rows back or point the Worker at the restored database:
   ```bash
   npx wrangler d1 create crm-restore
   npx wrangler d1 execute crm-restore --remote --file "backups/crm-2026-12-07-0300.sql"
   # compare, then set database_id for DB in wrangler.jsonc and deploy
   ```
4. A deleted workspace is gone: its rows and its R2 objects were removed by key.
   Only a pre-deletion export (`GET /api/export/workspace.json`, or a D1 export)
   can bring it back; records cannot be reconstructed from R2 alone.
5. Re-upload lost attachments from the operator's own copy; `files` rows tell you
   exactly which keys are missing.

## 3. Failed or corrupted migration

**Signals:** the app answers `503 migration_required`; `npm run migrate:remote`
fails halfway; a query errors right after a deploy.

1. The Worker refuses to serve data when `schema_migrations` is behind
   `SCHEMA_VERSION` — that is a safety feature, not the outage to bypass.
2. Check what applied: `SELECT version, applied_at FROM schema_migrations ORDER BY version`.
3. A migration that failed partway is **not** recorded, so re-running repeats its
   statements. Read the file and confirm each statement is idempotent
   (`IF NOT EXISTS`, rebuild-and-swap, or an `UPDATE` that can run twice) before
   retrying.
4. **Roll a migration back.** Migrations are append-only and there is no automatic
   down-migration, so "rollback" means one of:
   - **Roll the code back, keep the schema** when the new schema is additive
     (the normal case): `npx wrangler deployments rollback` to the previous
     version. Older code ignores new tables/columns. This is the first choice.
   - **Restore the data** when a migration transformed or removed data: deploy the
     previous Worker version, create a scratch database, load the pre-migration
     export, verify row counts, then point `DB` at it and deploy.
   - **Forward-fix** when the schema is inconsistent: never edit an applied file;
     add `migrations/00NN_fix_….sql`, bump `SCHEMA_VERSION`, `npm run migrate:remote`,
     `npm run check:schema -- --remote`, deploy.
5. After any of these: `npm run check:schema -- --remote`, then a signed-in read
   (`GET /api/me`) and one write, then clear the kill switch if you set it.

## 4. Provider outage (Cloudflare, D1, R2, Firebase)

1. Confirm scope: `curl -s …/api/health`, the Cloudflare status page, and the
   Firebase status page.
2. The app fails closed: no DB → `503 database_missing`; stale schema →
   `503 migration_required`; no AI binding → `503 ai_unavailable`; auth not
   configured → `503 auth_not_configured`. The UI shows a setup screen instead of
   pretending to work.
3. Do not retry-storm. Wait for the provider, then verify `/api/health` is
   `{ ok: true }` and a read works (`/api/contacts?pageSize=1`).
4. R2 outage: uploads fail with `503`; `files` rows stay valid and downloads fail
   until storage returns. Nothing to repair.
5. Firebase outage: sign-in and every authenticated request fail (401/503). The
   public demo, lead-form pages and share pages keep working.

## 5. Abuse

1. `npx wrangler tail` for the offending path; the limiter answers `429` with
   `Retry-After` and `X-RateLimit-*`.
2. One tenant: suspend it in `/platform`. One address: block at the edge (WAF
   rule) rather than raising limits.
3. Legitimate workflow hitting a limit: raise the bucket in `src/worker/security.ts`
   or the cap in `src/worker/limits.ts`, redeploy — do not disable the limiter.
4. Check the cost drivers: `SELECT COUNT(*) FROM activities`, R2 bytes in
   `/platform` → Usage, and the AI counters. The kill switch exists so a traffic
   spike cannot turn into a bill.

## 6. Backups (do this before you need them)

| What | How | Where |
| --- | --- | --- |
| Whole database | `.github/workflows/backup.yml` nightly `wrangler d1 export` | GitHub artifact, 30 days |
| Before every migration | `npm run backup` (script) or `wrangler d1 export` | `backups/` locally, off-platform |
| One workspace, portable JSON | `GET /api/export/workspace.json` (owner/admin), or Settings → Download backup | The customer's own copy |
| CSV per entity | `GET /api/export/contacts.csv` (and companies, deals) | The customer's own copy |
| R2 objects | Enable object versioning, or sync the bucket to a second bucket on a schedule | Cloudflare |

Test a restore into a scratch database (`wrangler d1 create crm-restore`) at least
once a quarter. A backup that has never been restored is a hope, not a backup.

## 7. Routine operations

- **Re-seed the public demo:** `curl -s …/api/demo/me` (creates `ws-demo` on first
  use); the 03:00 UTC cron clears and re-seeds it nightly.
- **Purge expired trash:** the daily cron hard-deletes rows past their 30-day
  window; run it by hand only if the schedule was paused.
- **Check the schema guard:** `npm run check:schema -- --remote` before and after
  every deploy.
- **Verify production after a deploy:** `/api/health` ok, one page load, one
  authenticated read, and the served asset hash changed.

## 8. After the incident

1. Write a short note: what happened, blast radius, what fixed it, what would
   have caught it earlier.
2. Add the missing control to `docs/threat-model.md`; a code bug goes to
   `docs/bug-ledger.md`, and a design change to `docs/decisions.md`.
3. If customer data was exposed, follow whatever notification obligation applies
   to the deployment. Platform audit rows (`/platform` → Audit) are the record of
   what an operator did and when.
