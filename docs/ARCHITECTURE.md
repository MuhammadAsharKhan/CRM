# Architecture

Trellis is one Cloudflare Worker. The React app, the JSON API, the public pages
and the cron jobs all run in that single deployment; D1 holds the rows and R2
holds file bytes.

## Request flow

```
browser
  │  GET /                     GET /api/contacts
  ▼                                  ▼
Cloudflare Worker (name: crm)
  ├─ /api/*  ──▶ requireDb ──▶ requireAuth ──▶ resolveWorkspace ──▶ route
  │                │              │                  │              │
  │           schema check   Firebase ID token   memberships     D1 / R2
  │                │              │                  │              │
  │               503            401                403          rows / bytes
  │
  ├─ /f/:slug, /s/:token ──▶ public page (no token, no workspace cookie)
  └─ /*  ──▶ ASSETS binding: the built SPA, hashed chunks

cron: */15 cadence steps + webhook drain · 07:00 rotting · 03:00 demo + trash
```

A request either reaches a route with `c.get('workspace')` populated, or it stops
earlier with a JSON error: `503 migration_required` (database behind the code),
`401 unauthenticated`, `403 access_revoked`, `403 workspace_suspended`,
`403 forbidden` (role matrix), `404` (a record in another workspace is
indistinguishable from a missing one).

## Directories

| Path | Owns |
| --- | --- |
| `src/worker/index.ts` | Route table, middleware order, error handler, HTML entry points |
| `src/worker/routes/*` | One Hono router per surface (contacts, deals, platform, public forms…) |
| `src/worker/auth.ts`, `firebase.ts` | ID token verification, session context, same-origin check |
| `src/worker/tenancy.ts` | Workspace resolution, first-sign-in provisioning, profile sync |
| `src/worker/permissions.ts` | The role matrix; the only place a role becomes an allow/deny |
| `src/worker/db.ts` | `SCHEMA_VERSION`, the schema guard, shared SQL fragments, mappers |
| `src/worker/{limits,security,observability}.ts` | Free-plan meters, rate limits, redacted logs |
| `src/shared/*` | Types, request parsers, CSV, custom fields, pagination shared by both sides |
| `src/app/pages/*` | One screen per route, lazily loaded |
| `src/app/components/*` | Primitives and the feature panels the pages compose |
| `src/app/lib/*` | Authorised fetch, TanStack Query hooks, Firebase session, actions |
| `migrations/*.sql` | Append-only schema history, applied by `scripts/migrate.mjs` |
| `tests/*` | `node:test` suites; in-process Worker harness plus a live-server harness |

## Authentication and authorization

1. The browser signs in through Firebase (Google or email/password) and keeps the
   ID token in memory.
2. Every `/api/*` call sends `Authorization: Bearer <id token>`. The Worker
   verifies issuer, audience, expiry and `auth_time` against the configured
   Firebase project, using Google's signing keys cached in KV.
3. The verified claims are upserted into `users` (email, name, picture) on every
   resolve, so a profile change in Firebase reaches the app.
4. `memberships` decides the workspace and the role. No membership means a
   personal workspace is provisioned on first use; a deactivated one means
   `403 access_revoked`.
5. `permissions.ts` maps `(role, action)` to allow/deny, and routes call
   `forbidUnless` / `forbidRecord`. The UI mirrors the matrix but is not trusted.

Firebase proves who you are. The Worker decides what you may do.

## The tenancy rule

Every tenant-owned table has `workspace_id`. Every statement that touches one
filters it, and the value always comes from the session:

```ts
const workspaceId = c.get('workspace').id      // resolved from memberships
db.prepare('SELECT … FROM contacts WHERE workspace_id = ? AND id = ?')
  .bind(workspaceId, id)                        // never from a header or body
```

`scripts/check-tenant-sql.mjs` scans the Worker for SQL literals and fails when a
statement names a tenant table without a `workspace_id` predicate. The only
escape hatch is a `// tenant-global:` comment explaining which unguessable secret
reaches the row instead (invitation tokens, form slugs, share tokens).
`tests/isolation.test.mjs` proves the rule per table from the other side: create
in workspace A, then GET, PATCH and DELETE from B, and expect `404`.

## Storage and limits

D1 is a single database; tenancy is rows, not databases. R2 keys are
`<workspace_id>/<uuid>` and are only ever reached through a `files` row, so a
leaked key is not an access path. Free-plan caps (10,000 records, 5 members,
500 MB files, 50 AI drafts a day, 2,000 import rows, 5 webhooks) are enforced in
`limits.ts`; the platform kill switch pauses expensive work at 90% of a daily
budget.
