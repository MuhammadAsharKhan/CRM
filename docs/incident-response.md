# Incident response

> **Superseded by [`docs/runbook.md`](runbook.md)**, which covers the multi-tenant
> deployment (Firebase identity, workspaces, the platform kill switch). This file is
> kept for the original single-workspace reasoning; do not follow it as current
> procedure.

Date: 2026-11-14 · Applies to: the single-workspace CRM Worker, its D1 database and R2 bucket.

This is a one-operator runbook: it says what to do first, what to check and how to recover, in the order you need it.

## 0. First five minutes

1. **Stop the bleeding, not the evidence.** If the instance is being abused, unpublish/disable the route in Cloudflare or put Access in front of it — do not delete data.
2. Note the time, what you saw and what you changed (`docs/reports/` or an incident note).
3. Decide the class below and follow it. When in doubt, treat it as a data-integrity incident and take a D1 export **before** any repair.
4. If a user reports a failure, ask for the `X-Request-Id` shown in their browser's network tab: every log line carries it, along with `instanceId` and `appVersion` (see `docs/observability.md`). `GET /api/health` tells you whether a binding is `degraded`, `migration_required` or missing before you dig further.

Useful commands:

```bash
npm run audit                 # dependency advisories (OSV)
npx wrangler d1 export crm --remote --output backup-$(date +%s).sql
npx wrangler d1 execute crm --remote --command "SELECT MAX(version) FROM schema_migrations"
npx wrangler tail             # live Worker logs
```

## 1. Credential compromise (Cloudflare account, API token, or the deployed URL leaking)

**Signals:** unexpected deploys, unknown API tokens, traffic from unfamiliar places.

1. Rotate the Cloudflare API token used by Wrangler (`wrangler logout`, create a new scoped token, `wrangler login`).
2. Roll the deployment: `npm run build && npx wrangler deploy` from a clean checkout — this replaces any tampered Worker code.
3. Review `wrangler deployments list` for changes you did not make.
4. If the URL leaked and the instance must stay private, put Cloudflare Access (or an equivalent) in front of it until accounts exist.
5. There are no application secrets in this build; when integrations arrive, rotate them here and redeploy.

**Do not** delete D1/R2 to "reset" — that destroys evidence and data.

## 2. Accidental deletion of records

**Signals:** a user reports a missing contact/deal; a workspace reset ran by mistake.

1. Stop writes: put the app behind Access or take it offline.
2. Export what is left: `npx wrangler d1 export crm --remote --output post-incident.sql`.
3. Restore from the most recent export into a **new** database first (`wrangler d1 create crm-restore`), verify the rows, then either copy the missing rows back or point the Worker at the restored database (`wrangler.jsonc` binding + deploy).
4. Re-upload any lost R2 objects from backups; keys are `<owner>/<fileId>`, so the `files` table tells you exactly what is missing.
5. Record what was lost and when the last good backup was.

**Precondition:** this runbook is only as good as your backups — see §6.

## 3. Corrupted or failed migration

**Signals:** the app shows `migration_required`; `npm run migrate` fails halfway; a query errors after a deploy.

1. The Worker refuses to serve data when `schema_migrations` is behind `SCHEMA_VERSION` (currently 5) — that is a safety feature, not an outage to bypass.
2. Check what was applied: `SELECT * FROM schema_migrations ORDER BY version`.
3. A migration that failed partway is **not** recorded, so re-running it repeats its statements. Read the file and confirm each statement is safe to repeat (`IF NOT EXISTS`, or idempotent `UPDATE`s) before retrying.
4. If the schema is inconsistent, restore the pre-migration export and roll the Worker back to the previous deployment (`wrangler rollback`), fix the migration, then migrate forward.
5. **Forward-fix policy:** never edit an applied migration. Add `000N_...` with the correction.

## 4. Provider outage (Cloudflare, D1, R2)

1. Confirm scope: `curl -s https://<origin>/api/health` and the Cloudflare status page.
2. The app fails closed: no DB → `503 database_missing`; no bucket → `503 storage_missing`; stale schema → `503 migration_required`. The UI shows a setup screen rather than pretending to work.
3. Do not retry-storm the provider; wait, then verify health (`{ ok: true }`) and a read (`GET /api/contacts?pageSize=1`).
4. R2 outage: uploads fail with 503; existing rows stay valid and downloads fail until storage returns. Nothing to repair.
5. After recovery, re-run the three checks: `node scripts/dev/security-check.mjs`, `node scripts/dev/api-contract.mjs`, `node scripts/dev/kanban-concurrency.mjs` (local server pointed at the environment).

## 5. Abuse (rate-limit bypass or resource exhaustion)

1. `wrangler tail` for the offending path; the limiter returns `429` with `Retry-After` and `X-RateLimit-*`.
2. If a single client is responsible, block at the edge (WAF rule / Access policy) rather than raising limits.
3. If a legitimate workflow hits limits, raise the bucket in `src/worker/security.ts` and redeploy — do not disable the limiter.
4. Check D1 sizes: `SELECT COUNT(*) FROM activities;` — unbounded activity growth is the most likely cost driver.

## 6. Backups (do this before you need them)

- Nightly (or before every deploy): `npx wrangler d1 export crm --remote --output backups/crm-$(date +%F).sql` and store it off-platform.
- R2: enable object versioning or a scheduled sync to a second bucket.
- Test a restore into a scratch database at least once per quarter.

## 7. After the incident

1. Write a short note: what happened, blast radius, what fixed it, what would have caught it earlier.
2. Add the missing control to `docs/threat-model.md` and, if it is a code bug, to `docs/bug-ledger.md`.
3. If customer data was exposed, follow whatever notification obligation applies to the deployment.
