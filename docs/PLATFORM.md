# Platform console (control plane)

Trellis has two surfaces:

| Surface | Who | Mount | Sees |
| --- | --- | --- | --- |
| Data plane | Workspace members | `/api/*`, the app shell | Their own workspace's records |
| Control plane | Platform operators | `/api/platform/*`, `/platform` | Counts, status, storage, usage |

An operator is **not** a super-member. The role unlocks `/api/platform/*` and
nothing else: `requirePlatformAdmin` never runs `requireWorkspace`, and every
tenant route keeps using `workspace_id` from the session. A person can be a
platform admin *and* a member of one or more workspaces; the roles are
orthogonal and neither implies the other.

## Why record contents are hidden from the operator

The console exists to answer "is the deployment healthy, and is any workspace
abusing its free allowance?" — never "what does this customer's pipeline look
like?". Three reasons:

1. **Audit.** A support engineer with read access to every note is a standing
   insider risk; an aggregate-only console removes the capability instead of
   relying on good behaviour.
2. **GDPR / data minimisation.** Customer content is processed on the basis of
   the workspace's own relationship with its contacts. A platform operator is
   not a party to that, so it has no lawful basis to read names, emails, notes or
   file bytes.
3. **Blast radius.** A compromised operator token cannot exfiltrate a CRM. The
   worst it can do is suspend a workspace (reversible) or pause expensive work
   (also reversible, and audited).

`scripts/check-control-plane.mjs` enforces this mechanically. It scans
`src/worker/routes/platform.ts` for customer-content tables and fails the build
unless the statement is a `COUNT(*)`/`SUM(...)` aggregate grouped by
`workspace_id`. It runs inside `npm test`, before the server starts.

## Becoming an operator

There is no endpoint that grants the role.

1. Set `SUPERADMIN_EMAILS` (comma-separated) in `wrangler.jsonc` vars, or in
   `.dev.vars` locally.
2. Sign in to the app once with that address, so a `users` row exists.
3. Load `/api/platform/overview` (or `/platform`). The first platform request
   after the row exists inserts a `platform_admins` row from the env var.

The insert is `INSERT OR IGNORE` on `user_id`, so restarting, redeploying or a
second isolate adds nothing. A user who does not exist yet is skipped and picked
up on the next platform request.

## Turning the role off

Revoke without a deploy:

```sql
UPDATE platform_admins SET revoked_at = strftime('%s','now') * 1000 WHERE user_id = '<firebase uid>';
```

Revoked rows are not re-granted by bootstrapping (the script only inserts when
the row is absent). To remove somebody from `SUPERADMIN_EMAILS` as well, edit the
var and redeploy; their row stays revoked.

## Access rules

Every request to `/api/platform/*` must pass, in this order:

1. **IP allowlist** — optional `PLATFORM_IP_ALLOWLIST` (CSV of IPv4 addresses or
   CIDRs; IPv6 entries are matched exactly). Not in the list → 404.
2. **Same-origin** — every mutation must carry the app's own `Origin`.
3. **A verified Firebase ID token** with `email_verified: true`.
4. **MFA** — when `FIREBASE_REQUIRE_MFA=true`, the token must have been minted
   after a second-factor challenge (`firebase.sign_in_second_factor`).
5. **An active `platform_admins` row.**

Every failure is **404 `not_found`**, never 401/403: a tenant must not learn that
the control plane exists at all. Rate limit: 60 requests per minute per IP.

## What the API returns

- `GET /api/platform/overview` — deployment totals, the free-tier budgets, the
  degraded flag and the reset time.
- `GET /api/platform/workspaces?page&pageSize&q` — one row per workspace:
  `id, name, ownerEmail, memberCount, recordCounts {contacts, companies, deals,
  tasks}, storageBytes, status, createdAt, lastActivityAt`. Nothing else.
- `GET /api/platform/workspaces/:id` — the same shape plus today's usage.
- `POST /api/platform/workspaces/:id/suspend` — `{ reason }`. Reversible.
- `POST /api/platform/workspaces/:id/unsuspend` — no body.
- `POST /api/platform/demo/reset` — re-seeds the demo workspace (idempotent,
  and reports `reset: false` when no demo workspace has been opened yet).
- `GET /api/platform/usage` — per-metric counters vs the limits, seven-day
  history, kill-switch state.
- `POST /api/platform/kill-switch` — `{ enabled, reason }`.
- `GET /api/platform/audit?page&pageSize&action` — platform actions only
  (`workspace_id IS NULL` and the actor is a platform admin).
- `GET /api/platform/health` — `/api/health` plus per-binding diagnostics.

## Suspension

`workspaces.status` is `active | suspended | archived` (archiving is not
implemented). `requireWorkspace` refuses every tenant request for a suspended
workspace with `403 workspace_suspended`. Nothing is deleted: unsuspending
restores access with all data intact. Platform routes are unaffected, so an
operator can always undo it.

## Kill switch

When enabled, `POST /api/ai/*`, `POST /api/import/*` and
`POST /api/sequences/:id/enroll` answer `503 service_busy` with a `Retry-After`
that points at 00:00 UTC. Cheap reads, ordinary writes, exports and everything
else keep working. The switch is a row in `platform_settings`, read on each
expensive request — one indexed point read, no cache to invalidate.

A switch thrown during a UTC day expires when that day's counters reset, so a
forgotten pause cannot outlive the budget it was protecting; the row survives
for the audit trail. Turning it off early works the same way.

## Audit

Every platform mutation writes one `audit_events` row with `workspace_id NULL`,
`actor_id` = the operator, `action = 'platform.<verb>'`, `target_type`,
`target_id` and a JSON `metadata` (the reason, the previous status). Tenant
audit views filter by workspace, so these rows never appear there.

## If you fork this CRM

The first thing to change is `SUPERADMIN_EMAILS` — it is the only way into the
console, and a fork that keeps the original address hands that person operator
access to your deployment. The second is to read and re-review
`scripts/check-control-plane.mjs`: it is the guard that keeps customer content
out of the control plane, and it only knows the tables that existed when it was
written. Add every new tenant table to its `FORBIDDEN` list as you add it to
`TENANT_TABLES` in `scripts/check-tenant-sql.mjs`.
