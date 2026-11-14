# Report 07 — Validation and errors (Master Prompt 1, Step 6)

Date: 2026-11-14 · Status: **done** — 17/17 contract checks pass, Step 5 still 25/25, typecheck and build green.

## What the step asked for

> Put request/response schemas in `src/shared` and use them in both the Worker and the app. Standardise error responses with stable codes (keep the client working; keep generic 500s with no SQL/stack traces). Prevent mass assignment of protected fields and add idempotency-key support for retryable POST endpoints.

## What changed

| File | Change |
| --- | --- |
| `src/shared/errors.ts` | `ErrorCode` union, `ApiFailure`, `FieldErrors`, `firstFieldError` |
| `src/shared/schemas.ts` | Parsers for contacts, companies, deals, tasks, activities and the workspace name; only whitelisted keys are read |
| `src/worker/http.ts` | `fail()` (one failure shape), `readJson()` (400 instead of 500 on bad JSON), `idempotent()` |
| `migrations/0004_idempotency.sql` | `idempotency_keys` table + index |
| `src/worker/db.ts` | `SCHEMA_VERSION = 4` |
| `routes/{contacts,companies,deals,tasks,activities,workspace}.ts` | Parsers replace ad-hoc trimming; every error goes through `fail()`; the five create endpoints run through `idempotent()` |
| `src/worker/auth.ts`, `src/worker/index.ts` | `403 forbidden` and `500 internal_error` use the shared shape |
| `src/app/lib/api.ts` | `ApiError` carries `fields` and the stable `code` |
| `src/app/components/forms.tsx` | Contact/company/deal/task forms validate with the same parsers before submitting |
| `scripts/dev/api-contract.mjs` | Contract check script |
| `documentation.md`, `docs/decisions.md` | Error envelope, `Idempotency-Key`, D-007 |

## Error envelope

Every failure is now `{ error: <stable code>, message: <human text>, fields?: { [field]: message } }` with `Cache-Control: private, no-store`.

Codes: `validation_error`, `invalid_json`, `not_found`, `conflict`, `stale_write`, `neighbour_moved`, `invalid_neighbour`, `unauthorized`, `forbidden`, `payload_too_large`, `storage_missing`, `database_missing`, `migration_required`, `idempotency_conflict`, `internal_error`.

The client was already reading `message ?? error`, so existing screens kept working; `ApiError.code` and `ApiError.fields` are new.

## Mass assignment

Parsers read named keys only, so `owner_sub`, `id`, `hue`, `created_at`, `updated_at`, `version` and unknown keys (`role`, `billing`) are never bound. Verified by posting them and checking the stored row.

## Idempotency

`Idempotency-Key` (8–128 chars of `A-Za-z0-9._:-`) on `POST /contacts`, `/companies`, `/deals`, `/tasks`, `/activities`:

1. The key is **claimed** with `INSERT OR IGNORE` before the handler runs.
2. A replay with the same key returns the stored status and body plus `Idempotency-Replayed: true`.
3. A concurrent duplicate sees the claim (`status = 0`) and gets `409 idempotency_conflict`.
4. A handler failure releases the key so a retry can run; keys expire after 24 h (best-effort delete on the next write).

## Pass / fail — `node scripts/dev/api-contract.mjs`

| # | Check | Result |
| --- | --- | --- |
| 1 | Missing required field → `400 validation_error` + `fields.firstName` | **PASS** |
| 2 | Over-long value rejected instead of silently truncated | **PASS** |
| 3 | Unknown enum value rejected (`status`) | **PASS** |
| 4 | Malformed JSON → `400 invalid_json`, not 500 | **PASS** |
| 5 | Missing record → `404 not_found` | **PASS** |
| 6 | Empty activity body → field error | **PASS** |
| 7 | Create ignores `owner_sub`, `role`, `billing`, `version`, `id` | **PASS** |
| 8 | mass-assigned `createdAt` ignored | **PASS** (real timestamp kept) |
| 9 | Update ignores protected fields | **PASS** |
| 10 | First request with a key creates the deal | **PASS** (201) |
| 11 | Replay returns the same deal | **PASS** |
| 12 | Replay marked `Idempotency-Replayed` | **PASS** |
| 13 | Replay created no second row | **PASS** (1 copy) |
| 14 | Invalid `Idempotency-Key` rejected | **PASS** (400) |
| 15 | Two concurrent requests, one key → one row | **PASS** (201 + 409, 1 id) |
| 16 | 404 body has no SQL or stack traces | **PASS** |
| 17 | Fixture cleaned up | **PASS** |

Also run: `node scripts/dev/kanban-concurrency.mjs` → **25/25** (no Step 5 regressions), `tsc --noEmit` exit 0, `vite build` exit 0, migration 4 applied locally.

## Behaviour changes worth knowing

- **Over-long values now fail instead of being silently cut.** A title over 120/160 chars, a 200-char company name and similar return `400` with a field message. The forms validate first, so the UI shows a toast rather than losing text.
- **Empty optional strings become `null`** (`""` → `null`) in the shared parsers, matching what the UI sent before.
- **`PATCH /deals` no longer accepts a client `position`.** Step 5 moved positions to the server; the parser also no longer forwards it, which closes the last mass-assignment path into ordering.

## Not covered

- **No unit tests.** `bun test` is still unusable on this machine, so the checks are the executable scripts above, not a CI suite (Step 10).
- **Dialogs can't be driven** in this preview browser (hidden tab ⇒ framer-motion never completes), so the client-side form validation was verified by typecheck/build and by the shared parsers being the same code the API uses — not by clicking a form.
- **Idempotency is only on the five create endpoints.** Updates are naturally idempotent; file upload and workspace reset are not wrapped.
- **No rate limiting yet** (Step 7), and `fail()` messages are still per-endpoint prose rather than a message catalogue.

## Next step (awaiting permission)

Prompt 1, Step 7 — security hardening: CSRF/origin and security headers review, rate limiting, upload magic-byte validation, dependency scan, threat model and incident-response docs.
