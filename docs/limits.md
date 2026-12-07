# Hard-coded limits

State after Step 4 (pagination and bounds). Every list endpoint is now windowed and reports `total`/`hasMore`; nothing is silently truncated.

## Page size

| Rule | Value | Where |
| --- | --- | --- |
| Maximum `pageSize` on any list | **100** (`MAX_PAGE_SIZE`) | `src/shared/pagination.ts` |
| Default `pageSize` | 25 | `readPaging()` default |
| `pageSize=0` or negative | coerced to 1 | `readPaging()` |
| `page` negative/non-numeric | coerced to 0 | `readPaging()` |

## Per endpoint

| Endpoint | Default | Max | Shape |
| --- | --- | --- | --- |
| `GET /api/contacts` | 25 | 100 | `{ items, total, page, pageSize, hasMore }` |
| `GET /api/companies` | 25 | 100 | same + `sort=name\|recent` |
| `GET /api/tasks` | 25 | 100 | same + `status=open\|done\|all`, `q`, `contactId`, `dealId` |
| `GET /api/deals?view=list` | 50 | 100 | same |
| `GET /api/deals?perStage=` | 60 per stage | 200 per stage | `{ items, hasMore: {stage: bool}, perStage }` |
| `GET /api/deals?stage=&limit=&cursor=` | 50 | 200 | `{ items, nextCursor }` (single column slice) |
| `GET /api/activities?contactId\|dealId\|companyId` | 50 | 100 | `{ items, total, page, pageSize, hasMore }` |
| `GET /api/search` (grouped) | 5 per type | 5 | `{ contacts, companies, deals }` |
| `GET /api/search?type=contacts\|companies\|deals` | 25 | 100 | `{ items, total, page, pageSize, hasMore }` |

Detail endpoints still return a first page of their timeline (contact 50, deal 50, company 30) and now also return `activityTotal`, so the client knows whether more exist and can page via `/api/activities`.

## Fixed UI aggregates (bounded, not lists)

| Item | Limit | Where |
| --- | --- | --- |
| Overview recent activity | 8 | `routes/workspace.ts` |
| Overview upcoming tasks | 6 | `routes/workspace.ts` |

## Uploads

| Limit | Value | Where |
| --- | --- | --- |
| File size | 10 MB | `routes/files.ts` |
| Avatar size | 4 MB | `routes/files.ts` |
| Avatar formats | png/jpeg/webp/gif (client MIME) | `routes/files.ts` (B-02) |

## Input caps (silent truncation, unchanged)

Contact first/last 80, email 160, phone 40, title 80; company name 100, domain 120, industry 60, size 30, location 80; deal title 120; task title 160; activity body 2000; file name 200; workspace name 60. Truncation is still silent rather than a 400 (see Step 6 for shared validation).

## Kanban ordering

| Item | Value | Where |
| --- | --- | --- |
| Board slice per stage | 60 default, 200 max | `GET /api/deals?perStage=` |
| Cursor page size | 50 default, 200 max | `GET /api/deals?stage=` |
| Cursor encoding | `<position>\|<id>` | `parseCursor()` |
| Position values | client-supplied float, unchanged | `PATCH /api/deals/:id` (B-06) |

## Free-plan quotas (enforced server-side)

The product is free-only, so each workspace is capped inside the Cloudflare and
Firebase free allowances. Config lives in `src/worker/limits.ts` (`FREE_LIMITS`,
`PLATFORM_BUDGET`); counters live in `usage_counters` (migration 0013).

| Limit | Value | Enforced in |
| --- | --- | --- |
| Records (contacts + companies + deals) | 10,000 | `enforceRecordCapacity` middleware, CSV import, public lead forms |
| Members | 5 active (owner included) | `POST /api/invitations/:token/accept` |
| File storage | 500 MB/workspace, 10 MB/file, 4 MB/avatar | `routes/files.ts` |
| AI drafts | 50/workspace/day | `routes/ai.ts` (guarded `ai_usage` upsert) |
| Emails | 100/workspace/day | `routes/email-templates.ts` send, cadence cron (mailto drafts exempt) |
| CSV import | 2,000 rows | `routes/data.ts` |
| Webhooks | 5/workspace | `routes/webhooks.ts` |

Refusals are `402 plan_limit` (capacity) or `429 plan_limit` (daily) with
`{ error, message, metric, limit, used, resetsAt }`; `429` and `503` also carry
`Retry-After`. The deployment-wide kill switch (`PLATFORM_BUDGET`: 90k requests,
90k writes, 9.5k Neurons estimated at 50 Neurons per AI call) answers
`503 service_busy` for expensive work only.

Counters older than 7 days (`USAGE_RETENTION_DAYS`) are pruned by the nightly 03:00 cron in one bounded batch (`pruneUsageCounters`, 5,000 rows per run), so the table cannot grow without limit.

Counters: `requests` and `writes` are added after each successful mutation;
reads are sampled one in twenty (and the sample counts as twenty requests);
`r2_bytes` follows uploads; `ai_calls` and `emails` are the daily allowances, so
they are claimed before the work and refunded when it fails. Demo traffic and the
public share/form pages are not counted.

## Not limited at all

- Request rate (any endpoint).
- Concurrent connections/sessions (there are none).
- Import/upload concurrency or retries.
