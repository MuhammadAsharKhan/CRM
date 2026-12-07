// The platform console: a separate, monochrome control-plane shell.
//
// Deliberately not the tenant app: no marketing hero, no avatars, dense tables.
// Everything on this page is an aggregate — counts, storage, usage, status. No
// customer record content is requested or rendered, even for a listed workspace.

import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { Activity, AlertTriangle, Ban, Database, Gauge, ShieldCheck } from 'lucide-react'

import { ApiError } from '../lib/api'
import { cx } from '../lib/cx'
import { relativeTime } from '../lib/format'
import {
  useKillSwitch,
  usePlatformAudit,
  usePlatformHealth,
  usePlatformOverview,
  usePlatformUsage,
  usePlatformWorkspace,
  usePlatformWorkspaces,
  useResetDemo,
  useSuspendWorkspace,
  useUnsuspendWorkspace,
} from '../lib/platform-api'
import { Badge, Button, Input, useToast } from '../components/ui'

const TABS = ['Overview', 'Workspaces', 'Usage', 'Audit', 'Settings'] as const
type Tab = (typeof TABS)[number]

const MB = 1024 * 1024
const GB = 1024 * MB
function bytes(value: number): string {
  if (value >= GB) return `${(value / GB).toFixed(1)} GB`
  return `${Math.round(value / MB)} MB`
}

function Meter({ label, used, limit, unit = 'count' }: { label: string; used: number; limit: number; unit?: 'count' | 'bytes' }) {
  const ratio = limit ? Math.min(1, used / limit) : 0
  const fill = ratio >= 1 ? 'bg-danger' : ratio >= 0.9 ? 'bg-warning' : 'bg-fg'
  const show = (value: number) => (unit === 'bytes' ? bytes(value) : value.toLocaleString('en-US'))
  return (
    <div>
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-muted">{label}</span>
        <span className="tabular-nums text-faint">
          {show(used)} / {show(limit)}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
        <div className={cx('h-full rounded-full', fill)} style={{ width: `${Math.max(ratio > 0 ? 2 : 0, ratio * 100)}%` }} />
      </div>
    </div>
  )
}

export function Platform() {
  const navigate = useNavigate()
  const toast = useToast()
  const overview = usePlatformOverview()
  const [tab, setTab] = useState<Tab>('Overview')

  // Any refusal is a 404; a non-operator simply lands back in the app.
  useEffect(() => {
    if (!overview.error) return
    const notFound = overview.error instanceof ApiError ? overview.error.status === 404 : true
    if (notFound) navigate('/', { replace: true })
  }, [overview.error, navigate])

  if (overview.isLoading) {
    return (
      <div className="grid min-h-full place-items-center bg-bg p-8">
        <p className="text-[12.5px] text-muted" role="status">
          Checking operator access…
        </p>
      </div>
    )
  }
  if (!overview.data) return null

  return (
    <div className="min-h-full bg-bg font-[inherit]">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-3 px-5 py-3">
          <ShieldCheck className="size-4 text-fg" aria-hidden />
          <h1 className="text-[14px] font-semibold tracking-tight">Trellis platform</h1>
          <span className="text-[11.5px] text-faint">control plane</span>
          {overview.data.degraded && <Badge tone="warning">degraded</Badge>}
          <span className="ml-auto text-[11.5px] text-faint">resets {new Date(overview.data.resetsAt).toLocaleString()}</span>
          <Button size="sm" variant="ghost" onClick={() => navigate('/')}>
            Leave console
          </Button>
        </div>
        <div className="mx-auto flex max-w-[1180px] gap-1 px-4">
          {TABS.map((entry) => (
            <button
              key={entry}
              type="button"
              onClick={() => setTab(entry)}
              aria-pressed={tab === entry}
              className={cx(
                'h-9 rounded-t-tile px-3 text-[12.5px] font-medium transition-colors',
                tab === entry ? 'bg-bg text-fg' : 'text-muted hover:text-fg',
              )}
            >
              {entry}
            </button>
          ))}
        </div>
      </header>

      <div className="mx-auto max-w-[1180px] px-5 py-4">
        <p role="note" className="rounded-control border border-line bg-surface px-3 py-2 text-[12px] text-muted">
          Platform operator — customer record contents are not visible here by design.
        </p>
        <main className="mt-4">
          {tab === 'Overview' && <OverviewTab />}
          {tab === 'Workspaces' && <WorkspacesTab />}
          {tab === 'Usage' && <UsageTab />}
          {tab === 'Audit' && <AuditTab />}
          {tab === 'Settings' && <SettingsTab toast={toast} />}
        </main>
      </div>
    </div>
  )
}

function OverviewTab() {
  const { data } = usePlatformOverview()
  const usage = usePlatformUsage()
  const kill = useKillSwitch()
  const [confirming, setConfirming] = useState(false)
  if (!data) return null
  const state = usage.data?.killSwitch

  return (
    <div className="flex flex-col gap-4">
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {[
          ['Workspaces', data.totals.workspaces],
          ['Users', data.totals.users],
          ['Active members', data.totals.membersActive],
          ['Storage', bytes(data.totals.storageBytes)],
          ['AI calls today', data.totals.aiCallsToday],
          ['Requests today', data.totals.requestsToday],
          ['Writes today', data.totals.writesToday],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-card border border-line bg-surface p-3">
            <p className="text-[11px] uppercase tracking-wide text-faint">{label}</p>
            <p className="mt-1 text-[18px] font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-semibold">Deployment budget</h2>
          <div className="mt-3 flex flex-col gap-3">
            <Meter label="Requests today" used={data.totals.requestsToday} limit={data.limits.platform.requestsPerDay} />
            <Meter label="Writes today" used={data.totals.writesToday} limit={data.limits.platform.writesPerDay} />
            <Meter label="AI neurons (estimated)" used={data.totals.aiCallsToday * data.limits.neuronsPerAiCall} limit={data.limits.platform.neuronsPerDay} />
            <Meter label="R2 storage" used={data.limits.r2.storedBytes} limit={data.limits.r2.storageBytes} unit="bytes" />
            <Meter label="R2 uploads this month" used={data.limits.r2.writesThisMonth} limit={data.limits.r2.classAPerMonth} />
            <Meter label="R2 downloads this month" used={data.limits.r2.readsThisMonth} limit={data.limits.r2.classBPerMonth} />
          </div>
        </div>

        <div className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-semibold">Kill switch</h2>
          <p className="mt-1 text-[12px] text-muted">
            Pauses AI drafts, imports and sequence enrollments. Reads and ordinary writes keep working.
          </p>
          <p className="mt-2 text-[12px]">
            State:{' '}
            <span className={cx('font-medium', state?.enabled ? 'text-danger' : 'text-success')}>{state?.enabled ? 'paused' : 'running'}</span>
            {state?.enabled && state.reason && <span className="text-faint"> — {state.reason}</span>}
          </p>
          <div className="mt-3 flex items-center gap-2">
            {state?.enabled ? (
              <Button size="sm" onClick={() => kill.mutate({ enabled: false, reason: 'Resumed from the platform console.' })} loading={kill.isPending}>
                Resume expensive work
              </Button>
            ) : confirming ? (
              <>
                <Button size="sm" variant="danger" onClick={() => { kill.mutate({ enabled: true, reason: 'Paused from the platform console.' }); setConfirming(false) }} loading={kill.isPending}>
                  Yes, pause AI, imports and sequences
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
                <Ban className="size-3.5" />
                Pause expensive work
              </Button>
            )}
          </div>
          <p className="mt-3 text-[11px] text-faint">
            Cheap reads stay up throughout. Everything resumes at 00:00 UTC, or when switched back.
          </p>
        </div>
      </section>
    </div>
  )
}

function WorkspacesTab() {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const list = usePlatformWorkspaces({ q, page })
  const detail = usePlatformWorkspace(selected)
  const suspend = useSuspendWorkspace()
  const unsuspend = useUnsuspendWorkspace()
  const resetDemo = useResetDemo()
  const toast = useToast()

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Input value={q} onChange={(event) => { setQ(event.target.value); setPage(0) }} placeholder="Filter by workspace name" className="h-8 max-w-[280px] text-[12.5px]" aria-label="Filter workspaces" />
        <span className="text-[11.5px] text-faint">{list.data ? `${list.data.total} workspaces` : 'loading…'}</span>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() =>
            void resetDemo.mutateAsync().then((result) =>
              toast(
                result.reset
                  ? 'Demo workspace re-seeded'
                  : 'No demo workspace has been opened yet, so there was nothing to re-seed',
                result.reset ? undefined : 'neutral',
              ),
            )
          }
          loading={resetDemo.isPending}
        >
          Re-seed demo
        </Button>
      </div>

      <div className="overflow-x-auto rounded-card border border-line bg-surface">
        <table className="w-full text-left text-[12px]">
          <thead className="border-b border-line text-[11px] uppercase tracking-wide text-faint">
            <tr>
              <th className="px-3 py-2 font-medium">Workspace</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Members</th>
              <th className="px-3 py-2 text-right font-medium">Contacts</th>
              <th className="px-3 py-2 text-right font-medium">Companies</th>
              <th className="px-3 py-2 text-right font-medium">Deals</th>
              <th className="px-3 py-2 text-right font-medium">Tasks</th>
              <th className="px-3 py-2 text-right font-medium">Storage</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {(list.data?.items ?? []).map((workspace) => (
              <tr key={workspace.id} className={cx('cursor-pointer hover:bg-surface-2', selected === workspace.id && 'bg-surface-2')} onClick={() => setSelected(workspace.id)}>
                <td className="px-3 py-2">
                  <p className="font-medium">{workspace.name}</p>
                  <p className="text-[11px] text-faint">{workspace.ownerEmail ?? 'no owner'} · {workspace.id}</p>
                </td>
                <td className="px-3 py-2">
                  <Badge tone={workspace.status === 'active' ? 'success' : workspace.status === 'suspended' ? 'danger' : 'neutral'}>{workspace.status}</Badge>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{workspace.memberCount}</td>
                <td className="px-3 py-2 text-right tabular-nums">{workspace.recordCounts.contacts}</td>
                <td className="px-3 py-2 text-right tabular-nums">{workspace.recordCounts.companies}</td>
                <td className="px-3 py-2 text-right tabular-nums">{workspace.recordCounts.deals}</td>
                <td className="px-3 py-2 text-right tabular-nums">{workspace.recordCounts.tasks}</td>
                <td className="px-3 py-2 text-right tabular-nums">{bytes(workspace.storageBytes)}</td>
                <td className="px-3 py-2 text-right" onClick={(event) => event.stopPropagation()}>
                  {workspace.status === 'suspended' ? (
                    <button type="button" className="text-[12px] font-medium text-accent hover:underline" onClick={() => void unsuspend.mutateAsync({ id: workspace.id })}>
                      Unsuspend
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="text-[12px] font-medium text-danger hover:underline"
                      onClick={() => {
                        const reason = window.prompt(`Reason for suspending “${workspace.name}”?`, 'Operator review')
                        if (reason && reason.trim().length >= 3) void suspend.mutateAsync({ id: workspace.id, reason: reason.trim() }).then(() => toast('Workspace suspended'))
                      }}
                    >
                      Suspend
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {list.data && list.data.items.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-8 text-center text-muted">
                  No workspace matches that filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-2 text-[11.5px] text-faint">
        <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
          Previous
        </Button>
        <span>page {page + 1}</span>
        <Button size="sm" variant="ghost" disabled={!list.data?.hasMore} onClick={() => setPage((current) => current + 1)}>
          Next
        </Button>
      </div>

      {selected && (
        <section className="rounded-card border border-line bg-surface p-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold">{detail.data?.name ?? 'Loading…'}</h2>
            {detail.data && <Badge tone={detail.data.status === 'active' ? 'success' : 'danger'}>{detail.data.status}</Badge>}
            <button type="button" className="ml-auto text-[12px] text-muted hover:text-fg" onClick={() => setSelected(null)}>
              Close
            </button>
          </div>
          {detail.data && (
            <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12px] sm:grid-cols-4">
              {[
                ['Created', new Date(detail.data.createdAt).toLocaleDateString()],
                ['Owner', detail.data.ownerEmail ?? '—'],
                ['Members', detail.data.memberCount],
                ['Storage', bytes(detail.data.storageBytes)],
                ['Contacts', detail.data.recordCounts.contacts],
                ['Companies', detail.data.recordCounts.companies],
                ['Deals', detail.data.recordCounts.deals],
                ['Tasks', detail.data.recordCounts.tasks],
                ['Requests today', detail.data.requestsToday],
                ['Writes today', detail.data.writesToday],
                ['AI calls today', detail.data.aiCallsToday],
                ['Emails today', detail.data.emailsSentToday],
                ['Last activity', detail.data.lastActivityAt ? relativeTime(detail.data.lastActivityAt) : 'never'],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="mt-3 text-[11px] text-faint">Aggregate counts only. Contact names, notes and file contents are not part of this response.</p>
        </section>
      )}
    </div>
  )
}

function UsageTab() {
  const { data, error } = usePlatformUsage()
  if (error) return <p className="text-[12.5px] text-danger">{error.message}</p>
  if (!data) return <p className="text-[12.5px] text-muted">Reading usage…</p>
  const max = Math.max(1, ...data.history.map((day) => day.requests))

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-card border border-line bg-surface p-4">
        <h2 className="text-[12.5px] font-semibold">Today against the deployment's limits</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {data.metrics.map((metric) => (
            <Meter key={metric.label} label={`${metric.label} (${metric.percent}%)`} used={metric.used} limit={metric.limit} unit={metric.unit} />
          ))}
        </div>
      </section>

      <section className="rounded-card border border-line bg-surface p-4">
        <h2 className="text-[12.5px] font-semibold">Last 7 days</h2>
        <div className="mt-3 flex items-end gap-2" role="img" aria-label="Daily requests for the last seven days">
          {data.history.map((day) => (
            <div key={day.period} className="flex flex-1 flex-col items-center gap-1">
              <div className="flex h-[90px] w-full items-end" title={`${day.period}: ${day.requests} requests`}>
                <div className="w-full rounded-t-[3px] bg-fg/80" style={{ height: `${Math.max(2, (day.requests / max) * 100)}%` }} />
              </div>
              <span className="text-[10px] text-faint">{day.period.slice(5)}</span>
              <span className="text-[10px] tabular-nums text-muted">{day.requests}</span>
            </div>
          ))}
        </div>
      </section>

      <p className="text-[11.5px] text-faint">Counters reset at 00:00 UTC. Reads are sampled one in twenty; writes are exact.</p>
    </div>
  )
}

function AuditTab() {
  const [action, setAction] = useState('')
  const [page, setPage] = useState(0)
  const { data } = usePlatformAudit(action, page)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Input value={action} onChange={(event) => { setAction(event.target.value); setPage(0) }} placeholder="Filter by action (platform.workspace…)" className="h-8 max-w-[320px] text-[12.5px]" aria-label="Filter audit actions" />
        <span className="text-[11.5px] text-faint">{data ? `${data.total} entries` : 'loading…'}</span>
      </div>
      <div className="overflow-x-auto rounded-card border border-line bg-surface">
        <table className="w-full text-left text-[12px]">
          <thead className="border-b border-line text-[11px] uppercase tracking-wide text-faint">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Actor</th>
              <th className="px-3 py-2 font-medium">Action</th>
              <th className="px-3 py-2 font-medium">Target</th>
              <th className="px-3 py-2 font-medium">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {(data?.items ?? []).map((entry) => (
              <tr key={entry.id}>
                <td className="whitespace-nowrap px-3 py-2 text-faint">{new Date(entry.createdAt).toLocaleString()}</td>
                <td className="px-3 py-2">{entry.actorName ?? 'operator'}</td>
                <td className="px-3 py-2 font-mono text-[11.5px]">{entry.action}</td>
                <td className="px-3 py-2 text-muted">{entry.targetType}{entry.targetId ? ` · ${entry.targetId}` : ''}</td>
                <td className="max-w-[280px] truncate px-3 py-2 text-faint">{JSON.stringify(entry.metadata)}</td>
              </tr>
            ))}
            {data && data.items.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-muted">
                  No platform actions recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-2 text-[11.5px] text-faint">
        <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
          Previous
        </Button>
        <span>page {page + 1}</span>
        <Button size="sm" variant="ghost" disabled={!data?.hasMore} onClick={() => setPage((current) => current + 1)}>
          Next
        </Button>
      </div>
    </div>
  )
}

function SettingsTab({ toast }: { toast: (message: string, tone?: 'danger' | 'neutral') => void }) {
  const health = usePlatformHealth()
  const usage = usePlatformUsage()
  const rows = useMemo(
    () => [
      ['Schema version', health.data ? `${health.data.appliedSchemaVersion ?? '?'} / ${health.data.schemaVersion}` : '…'],
      ['App version', health.data?.appVersion ?? '…'],
      ['Bindings', health.data ? Object.entries(health.data.bindings).map(([name, status]) => `${name}:${status}`).join('  ') : '…'],
      ['SUPERADMIN_EMAILS', health.data ? `${health.data.superadminEmails} address(es) configured` : '…'],
      ['Kill switch', usage.data?.killSwitch.enabled ? `paused — ${usage.data.killSwitch.reason ?? 'no reason'}` : 'running'],
      ['Counter reset', usage.data ? new Date(usage.data.resetsAt).toLocaleString() : '…'],
    ],
    [health.data, usage.data],
  )

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-card border border-line bg-surface p-4">
        <h2 className="flex items-center gap-2 text-[12.5px] font-semibold">
          <Gauge className="size-3.5" /> Deployment
        </h2>
        <dl className="mt-3 grid gap-2 text-[12px] sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <Button size="sm" variant="ghost" className="mt-3" onClick={() => void health.refetch().then(() => toast('Health refreshed'))}>
          <Activity className="size-3.5" />
          Refresh health
        </Button>
      </section>

      <section className="rounded-card border border-line bg-surface p-4">
        <h2 className="flex items-center gap-2 text-[12.5px] font-semibold">
          <Database className="size-3.5" /> Bindings
        </h2>
        <ul className="mt-2 grid gap-1 text-[12px] sm:grid-cols-3">
          {Object.entries(health.data?.bindings ?? {}).map(([name, status]) => (
            <li key={name} className="flex items-center gap-1.5">
              <span className={cx('size-1.5 rounded-full', status === 'ok' ? 'bg-success' : 'bg-danger')} aria-hidden />
              <span className="font-mono text-[11.5px]">{name}</span>
              <span className="text-faint">{status}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-faint">
          <AlertTriangle className="size-3" />
          Operators never receive customer record contents; only the counts and statuses shown above.
        </p>
      </section>
    </div>
  )
}
