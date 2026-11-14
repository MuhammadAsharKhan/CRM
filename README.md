# CRM

A single-workspace CRM: overview dashboard, contacts, companies, a drag-and-drop
deal board, tasks, notes and file attachments. One Cloudflare Worker serves the
React app and a Hono JSON API, with D1 for data and R2 for files.

## Run it

```sh
bun install        # or: npm install --no-package-lock
npm run migrate    # create/upgrade the local D1 schema
bun run dev        # http://localhost:5173 with local D1 and R2 (Miniflare)
bun run build      # dist/client (assets) + dist/crm/index.js (Worker)
bun run typecheck  # tsc --noEmit
```

The schema comes from `migrations/*.sql`; the Worker never creates tables. If the
database is behind the code, the app answers `503 migration_required` and tells
you to run `npm run migrate`.

Every request is handled as the workspace owner, so the app opens straight into
the seeded sample workspace. Settings can rename it, restore the sample data or
clear it.

## Deploy

```sh
wrangler d1 create crm                 # paste the id into wrangler.jsonc
wrangler r2 bucket create crm-files
npm run migrate:remote                 # apply migrations to the deployed DB
npx wrangler deploy
```

`wrangler.jsonc` already routes `/api/*` to the Worker and everything else to the
SPA assets. `deploy.json` is an optional prebuilt upload manifest
(`dist/crm/index.js` + `dist/client`) if you would rather ship build output.

## Where things are

- `src/worker/` is the Hono API. `db.ts` owns the schema (created on the first
  request), `seed.ts` the sample data, `auth.ts` the workspace owner and the
  same-origin guard, `routes/*` the endpoints.
- `src/app/` is the React app. `components/ui.tsx` holds the primitives
  (buttons, inputs, dialogs, drawer, menus, toasts); `pages/*` the screens;
  `lib/api.ts` the data hooks (TanStack Query).
- `src/shared/types.ts` is the contract between the two.
- `src/styles.css` holds the design tokens. Everything rounded is a squircle
  via `corner-shape`; true circles use the `round` class.

## Security notes

Every `/api/*` route is handled as the workspace owner and scopes queries by
`owner_sub`. Mutations must be same-origin. Files are addressed by database row,
never by R2 key, so a leaked key is not enough to read an object. Personalised
responses are `Cache-Control: private, no-store`.

Because there is no account system, do not expose this Worker publicly with
data you would not share: anyone who can reach it shares the workspace.
