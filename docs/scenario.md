# End-to-end scenario

The product's acceptance scenario is **runnable, not a checklist**. It exists twice:
as an automated suite that drives the real Worker, and as a curl script for
exercising a deployment by hand.

## Automated (the one that must pass)

```bash
node --test tests/e2e-scenario.test.mjs     # ~0.4 s, in-process Worker + SQLite + memory R2
npm test                                    # the whole suite, including this file
```

It bundles `src/worker/index.ts` with esbuild and runs it against in-memory
SQLite and a memory R2 bucket (`tests/support/worker.mjs`), so it exercises the
real router, middleware, permissions and SQL. Every step asserts on the HTTP
answer **and** on the stored row or object.

Step 1 uses a locally minted, unsigned Firebase ID token with the same claims the
Google popup produces. That is the only substitution: the scenario needs no
Google account and no network, and the Worker still runs its full verification
path (issuer, audience, expiry, `auth_time`). The two logged-out steps (6 and 10)
send `Authorization` omitted entirely.

| # | What the user does | Endpoints exercised | Test |
| --- | --- | --- | --- |
| 1 | Signs up with Google as a new user | `GET /api/me` (first sign-in provisions a workspace) | step 1 |
| 2 | Onboards: workspace "Test Co", seed sample data | `POST /api/workspace/provision`, `GET /api/contacts` | step 2 |
| 3 | Creates a custom field "Lead source" (select) | `POST /api/custom-fields`, `POST /api/contacts` with `customData` | step 3 |
| 4 | Creates an "Enterprise" pipeline with 5 stages; moves a deal | `POST /api/pipelines`, `POST /api/deals`, `PATCH /api/deals/:id` (stage + version), `GET /api/deals?pipelineId=` | step 4 |
| 5 | Imports 20 contacts from CSV, exports, compares counts | `POST /api/import/contacts` (preview, then `commit=1`), `GET /api/contacts`, `GET /api/export/contacts.csv` | step 5 |
| 6 | Creates a web-to-lead form; submits it logged out; sees the contact and the "created" activity | `POST /api/lead-forms`, `POST /api/public/forms/:slug` (no token), `GET /api/contacts/:id` | step 6 |
| 7 | Adds a duplicate contact; runs detection; merges | `GET /api/duplicates?entity=contacts`, `POST /api/merge` | step 7 |
| 8 | Creates a sequence, enrolls the contact, forces the cron, sees the step | `POST /api/sequences`, `POST /api/sequences/:id/enroll`, cron `*/15 * * * *`, `GET /api/sequences/enrollments` | step 8 |
| 9 | @mentions a teammate in a note; verifies the notification | `POST /api/activities` (mention body), `GET /api/notifications` as the teammate | step 9 |
| 10 | Creates a share link; opens it logged out; verifies redaction | `POST /api/share-links`, `GET /api/public/share/:token` (no token), `GET /s/:token` (HTML) | step 10 |
| 11 | Invites a second user as viewer; verifies they cannot write | `POST /api/invitations`, `POST /api/invitations/:token/accept`, `POST /api/contacts` → 403 | step 11 |
| 12 | Owner removes the viewer; access to that workspace is revoked | `DELETE /api/members/:id`, `GET /api/me` as the removed user, plus the `access_revoked` branch | step 12 |
| 13 | Hits the AI cap; graceful 429 and the button hidden afterwards | `POST /api/ai/draft` → 429 `plan_limit`, `GET /api/usage`, `GET /api/me` (`ai.available`) | step 13 |
| 14 | Runs a full backup export; deletes the workspace; verifies cascade | `GET /api/export/workspace.json`, `DELETE /api/workspace`, row counts and the R2 bucket | step 14 |

### Two behaviours worth knowing

- **Step 12.** Signing in always provisions a personal workspace, so a teammate
  removed from *your* workspace lands in their own space instead of being locked
  out of Trellis. What is revoked is access to your workspace: it no longer
  resolves and its records answer `404`. `403 access_revoked` is the answer for an
  account whose only membership was revoked.
- **Step 14.** `DELETE /api/workspace` is owner-only, deletes every tenant row
  (children before `workspaces`), removes the R2 objects by the keys the `files`
  rows held, and keeps the `users` row, so the next request provisions a fresh
  workspace — exactly like a first sign-in.

## Manual (a deployment, with curl)

Set up once. `$TOKEN` is a Firebase ID token: sign in to the deployment in a
browser, open DevTools → Network, pick any `/api/*` request and copy the value
after `Bearer `. Tokens last an hour.

```bash
BASE=${APP_ORIGIN:?set APP_ORIGIN to your deployment URL}
TOKEN='eyJhbGciOi…'
api() { curl -sS -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
        -H "origin: $BASE" "$@"; }
```

1. **Sign up.** Sign in with Google in the browser. `api "$BASE/api/me"` returns
   your new workspace with `"role":"owner"`; `"onboarded":false`.
2. **Onboard.**
   ```bash
   api -X POST "$BASE/api/workspace/provision" \
     -d '{"name":"Test Co","timezone":"Europe/Berlin","sampleData":true}'
   api "$BASE/api/contacts?pageSize=1"     # total > 0
   ```
3. **Custom field.**
   ```bash
   api -X POST "$BASE/api/custom-fields" \
     -d '{"entityType":"contact","label":"Lead source","type":"select","options":["Google","Referral"]}'
   # then send a contact with {"customData":{"lead_source":"Google"}}
   ```
4. **Pipeline and a move.** `POST /api/pipelines` with
   `{"name":"Enterprise","stages":[{"label":"Discovery"},…5 total]}`. Create a deal
   with `pipelineId` and the first stage key, then move it with
   `PATCH /api/deals/<id>` `{"stage":"proposal","afterId":null,"beforeId":null,"version":<current>}`.
5. **Import 20, export, compare.**
   ```bash
   printf 'First name,Email\n' > team.csv
   for i in $(seq 1 20); do printf 'Person%s,p%s@test.test\n' "$i" "$i" >> team.csv; done
   curl -sS -H "authorization: Bearer $TOKEN" -H "origin: $BASE" \
     -F file=@team.csv -F commit=1 "$BASE/api/import/contacts"    # {"created":20}
   api "$BASE/api/export/contacts.csv" | wc -l                     # total + 1 header
   api "$BASE/api/contacts?pageSize=1" | jq .total
   ```
6. **Lead form, logged out.**
   ```bash
   FORM=$(api -X POST "$BASE/api/lead-forms" -d '{"name":"Demo request"}' | jq -r .form.slug)
   curl -sS -X POST "$BASE/api/public/forms/$FORM" -H 'content-type: application/json' \
     -d '{"name":"Form Lead","email":"lead@example.test"}'          # no auth header
   api "$BASE/api/contacts?q=lead@example.test" | jq '.items[0]'
   ```
7. **Duplicate and merge.** Create the same email twice, then
   `GET /api/duplicates?entity=contacts`, pick a cluster, and
   `POST /api/merge {"entity":"contacts","primaryId":"…","mergeIds":["…"]}`.
8. **Sequence and cron.** `POST /api/sequences {"name":"Cadence","steps":[{"delayDays":0,"createTask":true}]}`,
   `POST /api/sequences/<id>/enroll {"contactIds":["…"]}`, wait for the 15-minute
   cron (or run it locally with `npm test`’s harness), then
   `GET /api/sequences/enrollments?contactId=…` shows `currentStep:1`.
9. **Mention.** `POST /api/activities {"kind":"note","body":"Hey @[Ric](<userId>)","dealId":"…"}`;
   the teammate signs in and `GET /api/notifications` lists a `mention`.
10. **Share link.** `POST /api/share-links {"entityType":"deal","entityId":"…","ttlDays":7}`
    gives `/s/<token>`; open it in a private window. The page shows the deal and the
    company/contact names, never an email, phone or internal note (and no API token).
11. **Invite a viewer.** `POST /api/invitations {"email":"…","role":"viewer"}` returns
    the link once; the invitee accepts it, then `POST /api/contacts` answers `403 forbidden`.
12. **Remove the viewer.** `DELETE /api/members/<userId>`; the viewer's
    `GET /api/me` no longer returns Test Co and its contact ids answer `404`.
13. **AI cap.** `POST /api/ai/draft` until the 51st answers
    `429 {"error":"plan_limit","metric":"ai_calls","limit":50,"used":50,"resetsAt":…}`;
    `GET /api/usage` shows the meter full, and the draft button is absent when
    `GET /api/me` reports `ai.available:false` (no `AI` binding).
14. **Backup and delete.**
    ```bash
    api "$BASE/api/export/workspace.json" > backup.json
    jq '{format,version,workspace,tables:(.tables|map_values(length))}' backup.json
    api -X DELETE "$BASE/api/workspace"          # {"ok":true,"deleted":{"files":n}}
    ```
    Reload the app: you are onboarded into a fresh workspace; nothing from the old
    one is reachable.

For anything that goes wrong during a manual run, `docs/runbook.md` has the
checks and the recovery paths.
