# Workspace migration verification

Run: 2026-11-14T20:39:35.189Z · baseline: backups/verify-before.json · mode: local

**25/25 checks passed.**

| Check | Result | Detail |
| --- | --- | --- |
| every legacy owner has exactly one workspace | PASS | 1 workspace(s) vs 1 owner(s) |
| workspace ws-6c6f63616c2d75736572 matches baseline | PASS | all 10 metrics equal |
| companies: no NULL workspace_id | PASS | 0 orphan(s) |
| contacts: no NULL workspace_id | PASS | 0 orphan(s) |
| deals: no NULL workspace_id | PASS | 0 orphan(s) |
| activities: no NULL workspace_id | PASS | 0 orphan(s) |
| tasks: no NULL workspace_id | PASS | 0 orphan(s) |
| files: no NULL workspace_id | PASS | 0 orphan(s) |
| deals → company stays inside one workspace | PASS | 0 cross-workspace link(s) |
| deals → contact stays inside one workspace | PASS | 0 cross-workspace link(s) |
| tasks → contact stays inside one workspace | PASS | 0 cross-workspace link(s) |
| tasks → deal stays inside one workspace | PASS | 0 cross-workspace link(s) |
| files → contact stays inside one workspace | PASS | 0 cross-workspace link(s) |
| files → deal stays inside one workspace | PASS | 0 cross-workspace link(s) |
| activities → contact stays inside one workspace | PASS | 0 cross-workspace link(s) |
| activities → deal stays inside one workspace | PASS | 0 cross-workspace link(s) |
| every workspace has an owner | PASS | 0 without one |
| every membership points at a user | PASS | 0 dangling |
| no active membership for a deactivated user | PASS | 0 |
| companies: total row count unchanged | PASS | 10 → 10 |
| contacts: total row count unchanged | PASS | 22 → 22 |
| deals: total row count unchanged | PASS | 26 → 26 |
| activities: total row count unchanged | PASS | 39 → 39 |
| tasks: total row count unchanged | PASS | 10 → 10 |
| files: total row count unchanged | PASS | 0 → 0 |

## Baseline

```json
{
  "local-user": {
    "name": "Alex's workspace",
    "companies": 10,
    "contacts": 22,
    "deals": 26,
    "activities": 39,
    "tasks": 10,
    "files": 0,
    "pipeline": 507800,
    "openDeals": 12,
    "wonThisMonth": 61100,
    "tasksDue": 4
  }
}
```
