# Deploying

This is the from-scratch path for your own Cloudflare account. It takes about ten
minutes and needs a Cloudflare account, a Firebase project, and `wrangler`
logged in (`npx wrangler login`).

## 1. Create the resources

```bash
npx wrangler d1 create crm
npx wrangler r2 bucket create crm-files
npx wrangler kv namespace create PUBLIC_JWK_CACHE_KV
```

Each command prints an id. Put them into `wrangler.jsonc`: the D1 id replaces
`REPLACE_WITH_YOUR_D1_DATABASE_ID`, the KV id replaces
`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`. The binding names (`DB`, `FILES`,
`PUBLIC_JWK_CACHE_KV`) and the names `crm` and `crm-files` are what the code
expects; change those only if you are prepared to change the code as well.

## 2. Configure Firebase

1. Create a Firebase project (the free Spark plan is enough; this app only uses
   Authentication).
2. Enable Google as a sign-in provider, and email/password if you want it.
3. Add your deployment hostname to Authentication → Settings → Authorized
   domains. A Worker on `*.workers.dev` needs its exact host there, plus
   `localhost` while you develop.
4. Register a Web app and copy its config into `.env` (see `.env.example`).
   These values are public identifiers; the Worker verifies tokens against
   `FIREBASE_PROJECT_ID`, which must be the same project.

## 3. Set secrets

```bash
npx wrangler secret put BREVO_API_KEY          # optional
npx wrangler secret put RESEND_API_KEY         # optional
npx wrangler secret put ERROR_REPORT_WEBHOOK   # optional
```

Set `SUPERADMIN_EMAILS` in `wrangler.jsonc` to the address that should operate
`/platform`. If you leave the placeholder there, no one is an operator and the
console returns 403 for everyone.

## 4. Apply the schema

```bash
npm run migrate:remote
npm run check:schema -- --remote
```

The first command applies `migrations/*.sql` in order and records each version in
`schema_migrations`. The second confirms the remote version equals
`SCHEMA_VERSION` in `src/worker/db.ts`. Deploying a Worker whose code expects a
newer schema than the database has is safe: it answers `503 migration_required`
instead of serving broken reads. That is the guard working, not a bug.

## 5. Deploy

```bash
npm run build
npx wrangler deploy
```

`wrangler deploy` prints the URL. For automated deploys, set these as
repository secrets; `.github/workflows/ci.yml` runs typecheck, tests and the
build, then migrates and deploys on `main`.

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | a token with Workers Scripts **Edit**, D1 **Edit**, Workers R2 Storage **Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | the account id from `npx wrangler whoami` |
| `D1_DATABASE_ID` | what `npx wrangler d1 list` prints for `crm` |
| `KV_NAMESPACE_ID` | what `npx wrangler kv namespace list` prints |
| `SUPERADMIN_EMAILS` | the address that should operate `/platform` |

`wrangler.jsonc` is committed with placeholders so the repository can be
published; the deploy job writes the last three in at run time with
`node scripts/inject-ids.mjs`. Run that script the same way yourself when you
need `npm run migrate:remote` or `npm run check:schema -- --remote` from your
machine, and `git checkout -- wrangler.jsonc` afterwards.

## 6. Verify

```bash
curl -s "$APP_ORIGIN/api/health" | jq
```

Expect `{ "ok": true, "schemaVersion": 18, "appliedSchemaVersion": 18, ... }`.
`ok: false` names the missing binding (`database_missing`, `auth_not_configured`,
`storage_missing`, `migration_required`), which is more useful than a status code
alone. Then sign in once in a browser: the first request provisions a workspace,
and `/demo` should render without signing in at all.

## Rolling back

`npx wrangler deployments list` then `npx wrangler deployments rollback`. Code goes
back; data does not. Because migrations are append-only and additive, the previous
version usually keeps working against the newer schema. If a migration changed
data rather than adding to it, restore from a backup: see `docs/runbook.md`,
"sections 2 and 3".

## Costs

The app is designed for the free tier: Workers 100k requests/day, D1 5 GB and
100k row writes/day, R2 10 GB, Workers AI 10k Neurons/day, Firebase Auth's free
allowance. `src/worker/limits.ts` sets the per-workspace caps just under each of
those, and the platform console pauses expensive work at 90% of a daily budget so
a spike degrades instead of billing.
