# Trellis

A multi-workspace CRM for small teams, running as a single Cloudflare Worker with a React frontend and D1 storage.

Live demo: https://crm.muhammadashar.workers.dev/demo (the demo workspace is read-only sample data)

Tech: Cloudflare Workers, Hono, D1, R2, React 19, React Router, TanStack Query, Tailwind CSS 4, Firebase Auth, TypeScript

## What it does

Trellis keeps a sales pipeline, the people and companies in it, the calls and emails around them, and the files that go with a deal. Contacts and companies have detail pages and custom fields. Deals live on a Kanban board where you drag a card to a stage, or edit it in a drawer. Tasks, notes and an activity feed hang off the same records, so the timeline for a contact is one scroll instead of four tabs.

Everything is scoped to a workspace. Members get one of four roles and the Worker enforces what each role may touch. There is a command palette on Cmd/Ctrl+K, a keyboard shortcuts sheet, and a five-step tour for the first session.

## Features

**Records.** Contacts, companies and deals with pagination at 25 rows per page, sorting, filters, saved segments (a named filter you can reopen), and custom fields of five types. Duplicate detection by email, phone, domain and name, with a merge that carries deals, tasks, notes and files to the surviving record.

**Pipeline.** Six default stages (Lead, Qualified, Proposal, Negotiation, Won, Lost) with editable probabilities, and as many extra pipelines as you want. Board moves use neighbour and version, so two people dragging at once do not overwrite each other.

**Activity.** Tasks with due dates, notes with @mentions that create notifications, and one feed per record. A 30-day trash keeps deleted rows recoverable, and Settings has a restore view.

**Files and import.** Attachments up to 10 MB per file, 500 MB per workspace. CSV import with a mapping preview and a 2,000-row cap, CSV export per entity, and a full workspace backup as one JSON file.

**Email.** Templates with merge tags and sequences run by a 15-minute cron. A sequence stops when the contact replies or the deal closes. Without a Brevo or Resend key the Worker drafts a `mailto:` link instead of sending, so the feature fails visibly rather than silently.

**Sharing.** Public share links for deals and companies, hashed at rest, expiring, and redacted: no contact emails, phone numbers or internal notes in the payload. Web-to-lead forms with a honeypot and a per-IP limit.

**Workspace.** Members, invitations (single-use, bound to an email, stored as a hash), four roles enforced by one matrix in `src/worker/permissions.ts`, and free-plan meters for records, members, storage, AI drafts, emails, imports and R2 operations. Going over returns `402` or `429` with the metric, the limit and the reset time in the body.

**Operator console.** `/platform` shows totals, per-workspace counts and usage, an audit log, suspension and a kill switch. It is aggregate-only: it cannot read customer record contents, and a lint keeps it that way.

## Screenshots

Captured from the local dev server against the demo workspace, 1440x900, light theme. Regenerate with `npm run dev` in one terminal and `node scripts/screenshot.mjs` in another; it accepts a base URL as its first argument or in `BASE_URL`.

![Overview dashboard](docs/screenshots/overview.png)

![Contacts list](docs/screenshots/contacts.png)

![Deal board](docs/screenshots/deal-board.png)

![Contact detail](docs/screenshots/contact-detail.png)

![Workspace settings](docs/screenshots/settings.png)

![Overview at 390x844](docs/screenshots/overview-mobile.png)

## Getting started

```bash
npm install
cp .env.example .env          # public Firebase web config
cp .env.example .dev.vars     # Worker variables
# fill in FIREBASE_PROJECT_ID and the KV binding name in .dev.vars
npm run migrate
npm run dev
# open http://localhost:5173
```

The first request creates a workspace for the signed-in user. If you skip the onboarding step it seeds sample data, so the app is never an empty screen.

## Configuration

| Variable | Where | What it does |
| --- | --- | --- |
| `VITE_FIREBASE_API_KEY` | `.env` | Firebase web API key. Public identifier. |
| `VITE_FIREBASE_AUTH_DOMAIN` | `.env` | Domain the browser signs in against. |
| `VITE_FIREBASE_PROJECT_ID` | `.env` | Firebase project for the client SDK. |
| `VITE_FIREBASE_APP_ID` | `.env` | Firebase web app id. |
| `FIREBASE_PROJECT_ID` | `wrangler.jsonc` vars | The project every ID token must belong to. |
| `PUBLIC_JWK_CACHE_KV` | `wrangler.jsonc` binding | KV namespace caching Google's signing keys. |
| `DB` | `wrangler.jsonc` binding | The D1 database. |
| `FILES` | `wrangler.jsonc` binding | The R2 bucket. |
| `BREVO_API_KEY`, `RESEND_API_KEY` | `wrangler secret put` | Optional email provider. |
| `ERROR_REPORT_WEBHOOK` | `wrangler secret put` | Optional sink for redacted error reports. |
| `SUPERADMIN_EMAILS` | `wrangler.jsonc` vars | Comma-separated. The only source of the operator role. |

Firebase web config values are public by design and safe to commit. The browser receives them in the bundle, and they authorise nothing on their own: every token is verified server-side against the project's signing keys. The `.env.example` file lists the ones you need. Anything else goes through `wrangler secret put`, never into the repo.

## Security notes

- Firebase web config (apiKey, authDomain, projectId, appId) is public by design. It identifies the project; it does not grant access.
- ID tokens are verified for issuer, audience, expiry and `auth_time`, with Google's keys cached in KV.
- Every tenant table carries `workspace_id`, and every query reads it from the session. `npm run check:tenant` fails the build on a statement without that predicate.
- Share links and invitation tokens are stored as SHA-256 hashes. A database read does not yield a usable link.
- Uploads are checked by content, not by the declared name: `src/worker/file-type.ts` sniffs magic bytes and refuses anything outside the allowlist.
- Logs redact tokens, cookies, email bodies and authorisation headers. `tests/redaction.test.mjs` holds the patterns to that.

## Architecture

```
browser ──▶ Worker (crm)
             ├─ /api/*  requireDb → requireAuth → resolveWorkspace → route → D1 / R2
             ├─ /f, /s  public pages, no session
             └─ /*       ASSETS binding (built React app, hashed chunks)
cron: */15 sequences + webhooks · 07:00 rotting deals · 03:00 demo + trash sweep
```

One deployment unit means one log stream, one rollback, no cross-service auth. The Worker serves the built assets as well as the API, so a deploy is atomic. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the auth flow, the directory map and the tenancy rule.

## Testing

```bash
npm run typecheck
npm test
```

271 tests across 42 files, covering auth and token edge cases, CRUD for every entity, tenant isolation per table, the role matrix, validation, pagination and ordering, migrations, uploads and redaction. `tests/e2e-scenario.test.mjs` is a 14-step product run: sign-up, create company and contact, import CSV, move a deal through stages, add a task, post a note, upload a file, invite a member, check the meters, export and delete. `npm test` also runs the tenant-SQL lint and the control-plane lint before the suites, and applies migrations to a throwaway D1 database first.

## Deploying

```bash
npx wrangler d1 create crm
npx wrangler r2 bucket create crm-files
npx wrangler kv namespace create PUBLIC_JWK_CACHE_KV    # paste the ids into wrangler.jsonc
npm run migrate:remote
npm run build && npx wrangler deploy
```

The D1 database and the R2 bucket have to exist before the first deploy, and the ids go into `wrangler.jsonc` where the placeholders are. `npm run check:schema -- --remote` confirms the remote schema matches `SCHEMA_VERSION` and is worth running after every migration. The deploy pipeline in `.github/workflows` runs typecheck, tests and the build on every push.

## Known limitations

- Authentication is Firebase-only: Google sign-in and email/password. There is no SAML, no SCIM and no enforced MFA.
- One workspace per person. `memberships` is many-to-many and the API is scoped correctly, but resolution takes the newest active membership and the UI has no workspace switcher.
- The demo workspace is one shared tenant, re-seeded nightly. Every visitor with the link sees the same sample data.
- Search is `LIKE`-based and scans the filtered set. That is fine under the 10,000-record cap and slow past it; there is no full-text index.
- Sequences and webhooks run on cron, so a step or a delivery can be up to 15 minutes late. There is no queue and no retry budget beyond three attempts.
- Restoring a workspace is a manual procedure from the JSON export (`docs/runbook.md`), not a button in the UI.
- There is no realtime channel. Two tabs see each other's changes on the next refetch, not instantly.
- The interface is English only. Dates and money follow the workspace timezone and locale, but the strings are not translated.
- AI drafting needs a Workers AI binding. Without one the button hides itself; with one it is capped at 50 drafts per workspace per day, not by token count.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the local setup, the migration and route recipes, and the test expectations. [agent.md](agent.md) is the rulebook if you are pointing an agent at this repo.

## License

MIT. See [LICENSE](LICENSE).
