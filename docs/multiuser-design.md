# Multi-user design

Status: **design approved for implementation** (Step 1 of Master Prompt 2) · Date: 2026-11-14
Scope: turn the single-owner CRM into workspace-based, multi-user software with server-enforced roles, assignees, attribution and an audit trail — without losing existing rows or files.

Code facts this design is built on (verified in the repo, not assumed):

- Tenancy is one `owner_sub` text column on `workspaces`, `companies`, `contacts`, `deals`, `activities`, `tasks`, `files`, `idempotency_keys` and `rate_limits`, always the literal `'local-user'` (`src/worker/auth.ts`).
- R2 keys are `<owner_sub>/<fileId>` and `<owner_sub>/avatars/<contactId>/<uuid>`; the row in `files` is the only way to reach a key (`src/worker/routes/files.ts`).
- Every route filters `owner_sub = c.get('user').sub`; `requireUser` also enforces same-origin mutations; there are no roles, no users table and no audit log (`docs/auth-reality.md`).
- Migrations are versioned 0001–0005 and applied by `scripts/migrate.mjs`; the Worker refuses to serve when `schema_migrations` is behind `SCHEMA_VERSION` (`src/worker/db.ts`).
- Tests run under `node:test` against a live Worker via `scripts/test.mjs`.

---

## 1. Goals and non-goals

**Goals**

1. A workspace owns CRM data; users join a workspace through a membership with a role.
2. Every endpoint enforces role permissions on the server.
3. Two users in different workspaces can never reach each other's data, through any endpoint.
4. Existing data and files survive the migration unchanged, verified row-by-row.
5. Every administrative action is auditable; records carry assignee and attribution.

**Non-goals (this prompt)**

- Real-time collaboration, presence, notifications delivery (profiles store preferences only).
- Multiple workspaces per user in v1 (schema supports it; UI and resolution do not expose it yet).
- Billing, metering, exports to third parties.
- Per-record sharing (a record is visible workspace-wide or, with restricted visibility, to its assignee).

## 2. Identity: the prerequisite decision

The prompt assumes an authenticated user. **This app has none** — `requireUser` attaches a hard-coded `LOCAL_USER` (`sub: 'local-user'`). Multi-user cannot be enforced without a real identity source, so this is the one blocking product decision.

| Option | What it means | Cost | Where it fits |
| --- | --- | --- | --- |
| **A. Hosted identity (OIDC)** — e.g. Cloudflare Access, Auth0, Clerk | Redirect + session cookie, server verifies a signed token/JWT, user rows keyed by `sub` | Third-party dependency + account | Fastest to a defensible multi-tenant product; requires vendor credentials |
| **B. First-party email accounts** (email + password or magic link) | Own `users`/sessions tables, password hashing (PBKDF2 via WebCrypto), email delivery needed for magic links | No vendor, but we own reset/verification flows and a mail provider | Best if "no third-party auth" is a product requirement; mail provider needed anyway for invitations |
| **C. Keep the loopback user, single-seat only** | No login; one workspace; roles are theoretical | Zero | Only acceptable as a demo, not for teams |

**Recommendation: A**, with the adapter written so B can replace it. Either way the code must not care: identity enters through one seam.

```ts
// src/worker/identity.ts (Step 3)
export interface Identity { userId: string; email: string | null; name: string | null }
export interface IdentityProvider { resolve(request: Request, env: Env): Promise<Identity | null> }
// v1 adapter: LoopbackIdentity → { userId: 'local-user', … } seeded as a real user row
// later: OidcIdentity / SessionIdentity → verifies token, returns the same shape
```

Rules: no route reads `owner_sub` from a request; `c.get('user').id` comes only from the provider; a request with no identity is `401 unauthenticated` (new code), never a fallback.

Until the decision is made, Steps 2 and the schema work can proceed; Steps 3–4 (resolution and roles) cannot be *enforced* without it. This document treats A as chosen for sequencing and records B as a drop-in alternative.

## 3. Target schema

New tables (Migration A, `0006_multiuser_foundation.sql`):

```sql
-- Users are people, independent of any workspace.
CREATE TABLE users (
  id          TEXT PRIMARY KEY,            -- provider sub (or legacy 'local-user')
  email       TEXT,                        -- normalised lower-case
  name        TEXT,
  picture     TEXT,                        -- avatar URL from the provider, optional
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deactivated')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;

-- Workspaces own CRM data. `legacy_owner_sub` is the mapping key during migration.
CREATE TABLE workspace_records (
  id          TEXT PRIMARY KEY,            -- new opaque id (uuid)
  name        TEXT NOT NULL,
  demo_mode   INTEGER NOT NULL DEFAULT 0,  -- 1 only in local/dev
  record_visibility TEXT NOT NULL DEFAULT 'all' CHECK (record_visibility IN ('all','assigned')),
  seeded_at   INTEGER,
  created_at  INTEGER NOT NULL,
  legacy_owner_sub TEXT UNIQUE             -- dropped in Migration C
);

CREATE TABLE memberships (
  workspace_id TEXT NOT NULL REFERENCES workspace_records(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner','admin','member','viewer')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','deactivated')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id, status);

CREATE TABLE invitations (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspace_records(id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
  token_hash   TEXT NOT NULL UNIQUE,        -- SHA-256 of a 32-byte random token
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  expires_at   INTEGER NOT NULL,
  invited_by   TEXT NOT NULL REFERENCES users(id),
  accepted_by  TEXT REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  accepted_at  INTEGER
);
CREATE INDEX invitations_workspace ON invitations(workspace_id, status);

CREATE TABLE audit_events (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id     TEXT,                        -- null for system events
  action       TEXT NOT NULL,               -- e.g. 'member.role_changed'
  target_type  TEXT,                        -- 'user' | 'contact' | 'workspace' | …
  target_id    TEXT,
  metadata     TEXT NOT NULL DEFAULT '{}',  -- JSON, non-sensitive only
  created_at   INTEGER NOT NULL
);
CREATE INDEX audit_workspace ON audit_events(workspace_id, created_at DESC);
```

Columns added to existing workspace-owned tables (Migration B, `0007_workspace_scope.sql`):

| Table | Added |
| --- | --- |
| `companies`, `contacts`, `deals`, `tasks` | `workspace_id TEXT`, `assignee_id TEXT`, `created_by TEXT`, `updated_by TEXT` |
| `activities` | `workspace_id TEXT`, `actor_id TEXT` |
| `files` | `workspace_id TEXT`, `uploaded_by TEXT` |
| `idempotency_keys`, `rate_limits` | `workspace_id TEXT` (replaces `owner_sub` as the key prefix in C) |

Then: backfill `workspace_id` from `legacy_owner_sub`, add composite indexes with `workspace_id` first (`companies_ws_name`, `contacts_ws_activity`, `deals_ws_stage_position`, `activities_ws_created`, `tasks_ws_order`, `files_ws_created`), and leave `owner_sub` in place until verification passes.

**Why `workspace_records`, not `workspaces`?** The current `workspaces` table is keyed by `owner_sub` and holds name/seeded_at. Renaming it in place would break the running Worker mid-migration (the old code still queries `workspaces`). Migration A creates the new table, copies `name`/`seeded_at`/`created_at`, and records `legacy_owner_sub`; Migration C renames it to `workspaces` and drops the old one. Two tables coexist for exactly one release.

## 4. Active-workspace resolution

Server-side only, from the authenticated identity:

1. Load `memberships` for `user_id` where `status = 'active'`.
2. Zero memberships → **v1 auto-provisions a personal workspace** owned by that user on first sign-in, which is what the seed flow already does for `local-user`. A workspace can also refuse auto-provisioning (`403 no_workspace`) once tenant policy exists.
3. Exactly one membership → that is the active workspace.
4. More than one → v1 picks the newest `memberships.created_at` and ignores client hints. If multi-workspace becomes a feature, accept `X-Workspace-Id` **only** after verifying an active membership for that user, and never fall back to "whatever the client sent".

`requireWorkspace` middleware resolves once per request and exposes `{ workspaceId, role }`; every query binds `workspace_id`, never `owner_sub`, from that point on. A deactivated user or membership fails at this step (`403 access_revoked`), which is what makes deactivation immediate.

## 5. Permission matrix

Legend: ✅ allowed · ⛔ denied · ⚠️ policy-dependent (flagged setting) · — not applicable.

| Resource | Action | owner | admin | member | viewer |
| --- | --- | --- | --- | --- | --- |
| Companies, contacts, deals, tasks, activities | view | ✅ | ✅ | ✅ ⚠️ visibility | ✅ ⚠️ visibility |
| " | create | ✅ | ✅ | ✅ | ⛔ |
| " | update | ✅ | ✅ | ✅ ⚠️ own/assigned | ⛔ |
| " | delete | ✅ | ✅ | ✅ ⚠️ own/assigned | ⛔ |
| " | assign (single or bulk) | ✅ | ✅ | ✅ if member may assign | ⛔ |
| " | export | ✅ | ✅ | ⛔ | ⛔ |
| Files | upload | ✅ | ✅ | ✅ | ⛔ |
| " | download / view | ✅ | ✅ | ✅ | ✅ |
| " | delete | ✅ | ✅ | ✅ (own upload) | ⛔ |
| Search, overview, reports | view | ✅ | ✅ | ✅ (scoped) | ✅ (scoped) |
| Workspace settings (name, visibility, demo mode) | read | ✅ | ✅ | ✅ | ✅ |
| " | update | ✅ | ✅ | ⛔ | ⛔ |
| Members and invitations | view list | ✅ | ✅ | ⛔ | ⛔ |
| " | invite / resend / revoke | ✅ | ✅ | ⛔ | ⛔ |
| " | change role | ✅ (any) | ✅ (admin↔member↔viewer only) | ⛔ | ⛔ |
| " | deactivate / remove | ✅ | ✅ (not an owner) | ⛔ | ⛔ |
| Audit log | view | ✅ | ✅ | ⛔ | ⛔ |
| Workspace delete / clear data / restore sample | execute | ✅ | ⛔ | ⛔ | ⛔ |
| Billing, plan, ownership transfer | any | ✅ | ⛔ | ⛔ | ⛔ |

Guards that must hold regardless of matrix:

- **Last owner**: an owner cannot demote themselves or be removed while they are the only owner (`409 last_owner`).
- **Self-escalation**: nobody can raise their own role; a role change must come from someone whose role outranks the target's new role.
- **Workspace consistency on links**: a deal's `company_id`/`contact_id`, a task's links, a file's target and an activity's links must belong to the same `workspace_id`; violation is `400 cross_workspace_link` (never 403, never a silent null).
- **Viewer flag**: `viewer` sits behind `ENABLE_VIEWER_ROLE` (default **off**). Flag off means the role is not offered in the UI and the invite/role APIs reject it; it never means "silently treat a viewer as a member".

Permission enforcement lives in `src/worker/permissions.ts`:

```ts
export type Role = 'owner' | 'admin' | 'member' | 'viewer'
export type Action = 'view' | 'create' | 'update' | 'delete' | 'assign' | 'export' | 'manage_settings' | 'manage_members' | 'manage_audit' | 'destructive'
export function can(role: Role, action: Action, ctx: { isSelf?: boolean; isAssigned?: boolean; visibility?: 'all' | 'assigned' }): boolean
```

`requirePermission(action)` is mounted on every route; route handlers additionally apply `visibility` predicates to SQL (`assignee_id = ?` when `visibility = 'assigned'` and the role is member/viewer). Tests iterate the full matrix rather than sampling it.

## 6. Assignees and attribution

- `assignee_id`, `created_by`, `updated_by` on companies, contacts, deals, tasks; `actor_id` on activities; `uploaded_by` on files.
- A record's assignee must be an active member of the same workspace; assigning to an outsider is `400 invalid_assignee`.
- `updated_by` is set from the session, never from the payload; `created_by` is immutable.
- Lists, Kanban board and task list gain `assignee=mine|unassigned|<userId>`; bulk assign is a single endpoint `POST /api/{contacts,deals}/assign { ids: string[], assigneeId: string | null }`, capped at 200 ids, transactional per workspace.
- Timelines show "Alice moved this from Proposal to Won"; record headers show assigned-to and last-updated-by.

## 7. Audit log

Recorded actions (minimum): `workspace.renamed`, `workspace.visibility_changed`, `workspace.reset`, `workspace.cleared`, `member.invited`, `member.invitation_resent`, `member.invitation_revoked`, `member.role_changed`, `member.deactivated`, `member.removed`, `member.joined`, `settings.updated`, and later `export.created` / `import.completed`.

Shape: `{ id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at }`, where `metadata` is a small JSON object with before/after values only for non-sensitive fields (role names, workspace name, counts). **Never** tokens, email bodies, file contents or record field values beyond enum/status changes.

`GET /api/audit?page=&pageSize=&action=&actorId=` is paginated (existing paging contract) and admin/owner only. Retention: 365 days, pruned by a documented query the operator runs (no scheduler exists yet).

Record-level history is a bounded subset — `stage`, `assignee_id`, `value`, `status` — written into `activities` as `kind = 'change'` with the actor, so it appears on the existing timeline without a second table. Activity rows remain capped by the existing timeline pagination.

## 8. Invitations

- 32 random bytes → `base64url` token, shown once in the response (and in the UI's "copy link" panel); only `SHA-256(token)` is stored.
- TTL 7 days default (`INVITE_TTL_HOURS`, 1–336).
- Accepting: `POST /api/invitations/accept { token }` — verifies hash, `status = 'pending'`, `expires_at > now`, matching email when the identity source provides one; creates/attaches the user and an active membership; marks the invitation `accepted` in the same transaction; replay returns `409 invitation_used`.
- Revoke/resend: status change + audit event; resend rotates the token (old link dies).
- Email delivery sits behind `interface EmailSender { sendInvite(...) }` with a no-op console implementation in v1 (link is copied from the UI). Choosing a provider is deferred and documented.

## 9. Migration plan

Three migrations, each independently reversible, applied by `npm run migrate`. **Order matters and each gate is a stop point.**

| # | File | Contents | Gate |
| --- | --- | --- | --- |
| Pre | — | Backup: `wrangler d1 export crm --remote --output backups/$(date +%F).sql`; list R2 keys (`wrangler r2 object list`) into `backups/r2-$(date +%F).txt` | Backup exists and is non-empty |
| A | `0006_multiuser_foundation.sql` | `users`, `workspace_records`, `memberships`, `invitations`, `audit_events`; one `workspace_records` row per `workspaces` row with `legacy_owner_sub`; an owner membership for the matching user; seed `users` from the legacy identity | `SELECT COUNT(*) FROM workspace_records` = legacy workspace count; every workspace has exactly one owner membership |
| B | `0007_workspace_scope.sql` | `workspace_id` + attribution columns on the six data tables, backfill from `legacy_owner_sub`, composite indexes; keep `owner_sub` | Verification script (§10) reports zero mismatches |
| C | `0008_workspace_not_null.sql` | Rebuild tables with `workspace_id NOT NULL` and workspace-consistent FKs where D1 supports them; rename `workspace_records` → `workspaces`; drop `owner_sub` and `legacy_owner_sub`; rekey `rate_limits`/`idempotency_keys` | Verification script passes **and** the user confirms; `SCHEMA_VERSION` bumped with the code release |

Each migration is additive within itself, so a failed run can simply be re-run after fixing (they do not record a version until the statements succeed; see `scripts/migrate.mjs`). Even so, each file sticks to `IF NOT EXISTS` / idempotent `UPDATE … WHERE … IS NULL` patterns so a partial apply is safe to repeat.

Deploy order (documented in `docs/multiuser-design.md` and repeated in the release notes): **backup → migrate A → deploy code that understands both shapes? ** No: because D1 and the Worker deploy separately, the Worker must tolerate the *pre*-migration shape until the migration lands. A and B are additive only (no column removed, no NOT NULL added), which is exactly why they are safe to run before the new code goes live. C is destructive and therefore ships *after* the verifying release has been live for a period the operator chooses.

### Files / R2

- No object is renamed, copied or deleted. Existing keys stay `<owner_sub>/<fileId>` and keep resolving because reads always go through the `files` row.
- New uploads use `<workspace_id>/<fileId>` (avatars `<workspace_id>/avatars/<contactId>/<uuid>`). Both shapes coexist; the row decides, so no lookup ever guesses from the key.
- Migration C does **not** move objects. A future, optional compaction could copy-then-switch with the documented process (copy → verify size/checksum per row → switch `files.key` → delete old object after the verification window), and is explicitly out of scope.

## 10. Verification script

`scripts/verify-workspace-migration.mjs` (runs before Migration C, and in `npm run test:unit` against a seeded legacy database):

1. **Row counts** per table before (snapshot file) and after, and per legacy `owner_sub` → `workspace_id`: `companies`, `contacts`, `deals`, `activities`, `tasks`, `files`.
2. **Nulls**: zero rows with `workspace_id IS NULL` after B.
3. **Relationship integrity**: deals whose company/contact is in another workspace; tasks whose contact/deal is in another workspace; files whose target is missing or cross-workspace; activities whose contact/deal/company disagree.
4. **Membership sanity**: every workspace has ≥ 1 owner; no duplicate `(workspace_id, user_id)`; no membership for a deactivated user that is still `active`.
5. **Files**: `files` row count equals R2 object count for the legacy prefix (via `wrangler r2 object list` output file), and every `files.key` starts with a known legacy or workspace prefix.
6. **Dashboard totals**: pipeline value, open-deal count, won-this-month, contacts, task-due — computed per workspace before and after, compared exactly.

Output: a JSON + human-readable report in `docs/reports/verification/YYYY-MM-DD-workspace-migration.md`, non-zero exit on any mismatch, and the counts echoed in the step report.

## 11. Rollback plan

| Stage | Rollback | Data impact |
| --- | --- | --- |
| A applied, code not deployed | `DROP TABLE audit_events, invitations, memberships, workspace_records; DELETE FROM users;` (users only if seeded) | None — no data touched |
| A applied + code deployed | Roll back the Worker to the previous deployment (`wrangler rollback`); the old code ignores the new tables | None |
| B applied + code deployed | Previous deployment still reads `owner_sub`; new columns are ignored | None |
| B + verification failed | Fix forward with a new migration (`0009_fix_…`); if unfixable, restore the pre-A export into a fresh database and repoint the binding | Restore from backup; R2 untouched |
| C applied | **No in-place rollback.** Recovery is restore-from-backup + redeploy of the matching Worker version | Full restore; requires the backup from the gate |

Rules: never edit an applied migration (forward-fix only, as established in D-001); never drop `owner_sub` (C) without a fresh export and a signed-off verification report; keep the previous Worker deployment available for rollback for at least one release cycle.

## 12. API and UI surface changes

- New: `GET/POST /api/invitations`, `POST /api/invitations/accept`, `POST /api/invitations/:id/resend|revoke`, `GET/PATCH/DELETE /api/members`, `GET /api/audit`, `POST /api/{contacts,deals}/assign`.
- Changed: every list/detail route scopes by `workspace_id` and role; `/api/me` returns `{ user, workspace, role, permissions }` so the UI can hide what it cannot do (the server still decides); destructive workspace routes become owner-only and demo-gated.
- UI: Settings → Team (members, invitations, roles, deactivation), role-aware controls, assignee filters and "assigned to" on records, audit log viewer for admins, invitation accept screen.

## 13. Test plan (Step 9, table-driven)

- **Matrix**: `role × resource × action` for every route, including files, search, overview and audit — generated from the same table as §5 so a drift in code or test fails the suite.
- **Isolation**: two workspaces, user B attempts every endpoint with A's ids → `404`/empty, never data; no distinguishable 403 leak.
- **Invitations**: single use, expiry, revoke, resend rotation, wrong-email acceptance, reuse → `409`.
- **Guards**: last owner, self-escalation, deactivated user, mass-assignment of `workspace_id`/`role`/`assignee_id`.
- **Migration**: seeded legacy database → run A/B → verification script asserts zero data loss (and a deliberate corruption case proves it fails loudly).

## 14. Risks and open decisions

| Risk | Mitigation |
| --- | --- |
| Prolonged dual-shape (`owner_sub` + `workspace_id`) invites a query that forgets the new column | One `requireWorkspace` middleware, grep test that no route file contains `owner_sub`, and the verification script's null check |
| D1 has no real FK enforcement across all rebuild paths | Application-level checks + verification queries + tests; documented in D-002 style |
| Identity provider decision blocks Steps 3–4 | Seam designed first; schema and migration proceed; no enforcement claimed until the provider exists |
| Audit table growth | 365-day retention query, indexed by `(workspace_id, created_at)` |
| Viewer role scope creep | Behind `ENABLE_VIEWER_ROLE`, default off |

**Decisions taken (2026-11-14, confirmed before Step 2):**

1. **Identity provider — A, hosted OIDC.** Identity enters through the `IdentityProvider` seam (§2); the adapter lands in Step 3 and no vendor credentials are stored in the repo.
2. **Member delete rights — only records they created or are assigned.** Enforced in `can()`/`requirePermission` plus an ownership predicate on delete (and update) for `member`; admins and owners may delete anything in the workspace. With `record_visibility = 'all'`, a member can therefore see everything but only delete their own/assigned rows.
3. **Invitation delivery — copy the link from the UI in v1.** `EmailSender` stays an interface with a console implementation; the token is shown once.
4. **Multiple workspaces per user — not in v1.** The schema supports it; resolution picks the single active membership and ignores client hints.

Remaining not covered here: they are recorded in `docs/decisions.md` (D-014).
3. **Invitations when no mail provider exists** — v1 copies a link from the UI (recommended) vs blocking on a provider.
4. **Multiple workspaces per user** — keep v1 single (recommended, matches the prompt) or build the switcher now.

## 15. Step mapping

| Prompt 2 step | Produces |
| --- | --- |
| 1 (this) | `docs/multiuser-design.md`, D-013, this matrix and migration plan |
| 2 | `scripts/backup-before-migration.mjs`, migrations 0006/0007 (+ verification script), `docs/reports/…-migration.md` |
| 3 | `src/worker/identity.ts`, `requireWorkspace`, migration 0008 gate |
| 4 | `src/worker/permissions.ts`, `requirePermission`, visibility predicates, link-consistency checks, guards |
| 5 | assignee + attribution columns in use, filters, bulk assign, timeline attribution |
| 6 | Team API + Settings → Team UI, profile/preferences, invitation email stub |
| 7 | audit writer, admin viewer, bounded change history |
| 8 | owner-only destructive actions, typed confirmation, demo gating |
| 9 | table-driven matrix tests, isolation tests, invitation lifecycle, migration test |
