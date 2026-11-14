# Auth reality — what the code actually does

Audited: 2026-11-14, against `src/worker/auth.ts`, `src/worker/index.ts`, `src/worker/env.ts`, `src/worker/routes/*`, `src/app/App.tsx`, `wrangler.jsonc`.

## Discrepancy resolved

`update.md` Part A10 lists "Sign in with Freebuff" and "loopback-only development user fallback" as existing. **That is stale.** `@freebuff/auth` was removed from `package.json`, `node_modules` and `bun.lock` earlier in this project, together with the SDK wrapper, the `/api/auth/status` route, the `FREEBUFF_*` bindings, `SignIn.tsx` and `.dev.vars.example`.

`documentation.md` matches the code: there is no authentication.

## Current model

| Concern | Reality | Evidence |
| --- | --- | --- |
| Identity | One hard-coded user: `sub: 'local-user'`, name "Alex Morgan", email `alex@yourcompany.com` | `src/worker/auth.ts` → `LOCAL_USER` |
| How it is attached | `requireUser` middleware sets `c.set('user', LOCAL_USER)` on every request | `src/worker/auth.ts`, mounted in `src/worker/index.ts` |
| Sessions / cookies | None. No cookie is ever set or read. | no `Set-Cookie` anywhere in `src/worker` |
| Login route | None. `/auth/*` falls through to the SPA HTML. | `app.notFound` → `env.ASSETS.fetch` |
| 401 path | None. `/api/me` cannot return 401. The frontend has no sign-in screen. | `src/app/App.tsx` |
| Tenancy boundary | `owner_sub` column, always the literal `'local-user'`. Every query filters on it. | all `src/worker/routes/*` |
| Same-origin guard | Non-GET/HEAD requests need `Origin` equal to the request origin, else `403` | `isSameOriginRequest`, `requireUser` |
| Cross-origin reads | Allowed (GET needs no `Origin`) | `requireUser` |
| Fail-closed behaviour | N/A — nothing to fail closed to. | — |
| Roles / permissions | None | — |
| Audit log | None | — |

## What this means

1. **The tenancy filter still works** — every row is written and read with `owner_sub = 'local-user'` — but it protects nothing, because every visitor *is* that owner.
2. **Any client that can reach the deployment has full read/write**, including `POST /api/workspace/reset` and `DELETE /api/workspace/data`.
3. `update.md` Part C ("Multi-user foundation") is therefore not a migration from `owner_sub` to workspaces alone; it also requires reintroducing authentication as the identity source. The migration can keep `owner_sub` as the workspace owner key.

## Preconditions for any paid/multi-user work

These are now designed: see `docs/multiuser-design.md` (Master Prompt 2, Step 1), which defines the identity seam, the workspace/membership schema, the permission matrix and the staged migration away from `owner_sub`. None of it is implemented yet.

- An identity provider (or first-party accounts) and a session model.
- Server-enforced roles and a permission matrix (update.md C2).
- Audit events for administrative and destructive actions (update.md C3, Prompt 2 Step 7).

Until then, the deployment must be treated as an internal, single-tenant tool, and the docs must not claim authentication or tenant isolation between customers.
