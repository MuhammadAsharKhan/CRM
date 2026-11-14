# Auth reality — what the code actually does

Audited: 2026-11-14, against `src/worker/auth.ts`, `src/worker/index.ts`, `src/worker/env.ts`, `src/worker/routes/*`, `src/app/App.tsx`, `wrangler.jsonc`.

## Discrepancy resolved

`update.md` Part A10 lists "Sign in with Freebuff" and "loopback-only development user fallback" as existing. **That is stale.** `@freebuff/auth` was removed from `package.json`, `node_modules` and `bun.lock` earlier in this project, together with the SDK wrapper, the `/api/auth/status` route, the `FREEBUFF_*` bindings, `SignIn.tsx` and `.dev.vars.example`.

`documentation.md` matches the code: there is no authentication.

## Current model

| Concern | Reality | Evidence |
| --- | --- | --- |
| Identity | One hard-coded user behind a `IdentityProvider` seam: `LoopbackIdentity` returns `{ userId: 'local-user', name: 'Alex Morgan', email: 'alex@yourcompany.com' }` | `src/worker/identity.ts` (`loopbackIdentity`), `src/worker/auth.ts` → `requireUser` |
| How it is attached | `requireUser` calls `identityProviderFor(env).resolve(request, env)` and sets `c.set('identity', …)` + the legacy `user` shape | `src/worker/auth.ts`, mounted in `src/worker/index.ts` |
| Sessions / cookies | None. No cookie is ever set or read. | no `Set-Cookie` anywhere in `src/worker` |
| Login route | None. `/auth/*` falls through to the SPA HTML. | `app.notFound` → `env.ASSETS.fetch` |
| 401 path | Implemented but unreachable today: `requireUser` returns `401 unauthenticated` when the provider resolves no identity, which the loopback adapter never does. | `src/worker/auth.ts` |
| Workspace resolution | `requireWorkspace` resolves the active membership server-side and provisions a personal workspace on first use; client-supplied workspace ids are ignored. | `src/worker/tenancy.ts`, `src/worker/index.ts` |
| Tenancy boundary | Two keys during the transition: `owner_sub` still scopes every query, and every row also carries `workspace_id` from the resolved workspace. | all `src/worker/routes/*` |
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

These are designed in `docs/multiuser-design.md` (Master Prompt 2, Step 1) and partially implemented: the schema and migrations (Step 2) and the identity seam + workspace resolution (Step 3) exist, using the loopback provider. Roles, permissions and audit events (Steps 4–7) are not implemented yet, so the deployment must still be treated as a single-tenant tool.

- An identity provider (or first-party accounts) and a session model.
- Server-enforced roles and a permission matrix (update.md C2).
- Audit events for administrative and destructive actions (update.md C3, Prompt 2 Step 7).

Until then, the deployment must be treated as an internal, single-tenant tool, and the docs must not claim authentication or tenant isolation between customers.
