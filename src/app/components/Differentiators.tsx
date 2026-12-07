import { AlertTriangle, Copy, Share2, Sparkles, Target, Webhook as WebhookIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import type {
  AiDraftType,
  AuditEvent,
  ForecastPeriod,
  Goal,
  ShareEntityType,
  ShareLink,
  Webhook,
} from '../../shared/types'
import { WEBHOOK_EVENTS } from '../../shared/types'
import {
  api,
  requestAiDraft,
  useApiMutation,
  useAudit,
  useForecast,
  useGoals,
  useMe,
  useMembers,
  useShareLinks,
  useWebhooks,
} from '../lib/api'
import { money, relativeTime } from '../lib/format'
import { useHref } from '../lib/nav'
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, Select, Skeleton, Textarea, useToast } from './ui'

// Forecast, goals, sharing, webhooks and AI drafting. Each piece degrades on its
// own: no Workers AI binding means no AI buttons, and the rest never depends on it.

function PeriodToggle({ period, onChange }: { period: ForecastPeriod; onChange: (period: ForecastPeriod) => void }) {
  return (
    <div className="flex rounded-control border border-line p-0.5">
      {(['month', 'quarter'] as const).map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          className={
            option === period
              ? 'rounded-[7px] bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-fg'
              : 'rounded-[7px] px-2.5 py-1 text-[12px] text-muted hover:text-fg'
          }
        >
          {option === 'month' ? 'Month' : 'Quarter'}
        </button>
      ))}
    </div>
  )
}

/** Weighted / best case / committed for the current period, split by pipeline. */
export function ForecastWidget() {
  const [period, setPeriod] = useState<ForecastPeriod>('month')
  const { data, isLoading, error } = useForecast(period)
  const max = data ? Math.max(1, ...data.byPipeline.map((bucket) => bucket.weighted)) : 1

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[14px] font-semibold">Forecast</h2>
        <PeriodToggle period={period} onChange={setPeriod} />
      </div>
      {error ? (
        <p className="mt-4 text-[12.5px] text-muted">The forecast is unavailable right now.</p>
      ) : isLoading || !data ? (
        <Skeleton className="mt-4 h-[120px]" />
      ) : (
        <>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {[
              { label: 'Weighted', value: data.weighted, hint: `${data.openCount} open` },
              { label: 'Best case', value: data.bestCase, hint: 'at full value' },
              { label: 'Committed', value: data.committed, hint: `${data.wonCount} won` },
            ].map((item) => (
              <div key={item.label}>
                <p className="text-[12px] text-muted">{item.label}</p>
                <p className="text-[19px] font-semibold tabular-nums tracking-tight">{money(item.value)}</p>
                <p className="text-[11.5px] text-faint">{item.hint}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-col gap-2">
            {data.byPipeline.length === 0 && <p className="text-[12.5px] text-faint">No open deals expected in this period.</p>}
            {data.byPipeline.slice(0, 4).map((bucket) => (
              <div key={bucket.id}>
                <div className="flex items-baseline justify-between text-[12.5px]">
                  <span className="truncate text-muted">{bucket.name}</span>
                  <span className="tabular-nums">{money(bucket.weighted)}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, (bucket.weighted / max) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[11.5px] text-faint">
            {data.start} to {data.end} · open deals without a close date count in every period
          </p>
        </>
      )}
    </Card>
  )
}

/** Target vs actual for this month's goals. */
export function GoalGauges() {
  const { data, isLoading, error } = useGoals('month')
  const href = useHref()
  const goals = data?.items ?? []

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-[14px] font-semibold">Goals</h2>
        <Link to={href('/settings')} className="text-[12.5px] text-muted hover:text-fg">
          Set goals
        </Link>
      </div>
      {error ? (
        <p className="mt-4 text-[12.5px] text-muted">Goals are unavailable right now.</p>
      ) : isLoading ? (
        <Skeleton className="mt-4 h-[100px]" />
      ) : goals.length === 0 ? (
        <EmptyState compact icon={<Target />} title="No goals yet" description="Set a monthly target in Settings to track it here." />
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          {goals.map((goal) => {
            const percent = goal.target > 0 ? Math.min(100, Math.round((goal.actual / goal.target) * 100)) : 0
            const reached = goal.target > 0 && goal.actual >= goal.target
            return (
              <div key={goal.id}>
                <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span className="truncate text-muted">
                    {goal.metric === 'revenue' ? 'Revenue' : 'Deals won'}
                    {goal.userName ? ` · ${goal.userName}` : ''}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {goal.metric === 'revenue' ? `${money(goal.actual)} / ${money(goal.target)}` : `${goal.actual} / ${goal.target}`}
                  </span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-raised">
                  <div className={reached ? 'h-full rounded-full bg-success' : 'h-full rounded-full bg-accent'} style={{ width: `${Math.max(2, percent)}%` }} />
                </div>
                <p className="mt-0.5 text-[11.5px] text-faint">{percent}% of target</p>
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

/** Creates a read-only public link and shows it once. */
export function ShareButton({ entityType, entityId, entityLabel }: { entityType: ShareEntityType; entityId: string; entityLabel?: string }) {
  const { data: me } = useMe()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [ttl, setTtl] = useState('30')
  const [url, setUrl] = useState<string | null>(null)
  const create = useApiMutation(
    (ttlDays: number) => api<{ url: string }>('/share-links', { method: 'POST', json: { entityType, entityId, ttlDays } }),
    ['share-links'],
  )

  if (me?.workspace.demoMode) return null
  const absolute = url && typeof window !== 'undefined' ? `${window.location.origin}${url}` : ''

  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setOpen(true)
          setUrl(null)
        }}
      >
        <Share2 />
        Share
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Share a read-only link"
        description={entityLabel ? `${entityLabel} — no emails, notes or editing.` : 'No emails, notes or editing.'}
        width={520}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Close</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              onClick={() =>
                create.mutate(Number(ttl), {
                  onSuccess: (result) => {
                    setUrl(result.url)
                    void navigator.clipboard.writeText(`${window.location.origin}${result.url}`).catch(() => undefined)
                    toast('Link created and copied')
                  },
                })
              }
            >
              Create link
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Expires after">
            <Select value={ttl} onChange={(event) => setTtl(event.target.value)}>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
            </Select>
          </Field>
          {url && (
            <div className="rounded-control border border-line p-3">
              <p className="text-[12px] text-faint">Anyone with this link can view the redacted record until it expires or is revoked.</p>
              <div className="mt-2 flex items-center gap-2">
                <Input readOnly value={absolute} onFocus={(event) => event.currentTarget.select()} />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Copy link"
                  onClick={() => {
                    void navigator.clipboard.writeText(absolute)
                    toast('Link copied')
                  }}
                >
                  <Copy />
                </Button>
              </div>
            </div>
          )}
          {create.error && <p className="text-[12.5px] text-danger">{create.error.message}</p>}
        </div>
      </Dialog>
    </>
  )
}

/** A Workers AI draft in an editable box. Hidden when the binding is missing. */
export function AiDraftButton({
  type,
  recordType,
  recordId,
  label,
}: {
  type: AiDraftType
  recordType: 'deal' | 'company'
  recordId: string
  label: string
}) {
  const { data: me } = useMe()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [remaining, setRemaining] = useState<number | null>(null)
  const draft = useApiMutation(
    () => requestAiDraft({ type, recordType, recordId }),
    [],
    {
      onSuccess: (result) => {
        setText(result.text)
        setRemaining(result.remaining)
      },
    },
  )

  // No binding, no button: the feature is optional by design.
  if (!me?.ai.available || me.workspace.demoMode) return null

  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setOpen(true)
          if (!text) draft.mutate(undefined)
        }}
      >
        <Sparkles />
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        description="Edit this before you use it — it is a draft, not a fact."
        width={560}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Close</Button>
            <Button loading={draft.isPending} onClick={() => draft.mutate(undefined)}>
              Redraft
            </Button>
            <Button
              variant="primary"
              disabled={!text}
              onClick={() => {
                void navigator.clipboard.writeText(text)
                toast('Draft copied')
              }}
            >
              <Copy />
              Copy
            </Button>
          </>
        }
      >
        {draft.isPending ? (
          <Skeleton className="h-[160px]" />
        ) : draft.error ? (
          <p className="text-[12.5px] text-danger">{draft.error.message}</p>
        ) : (
          <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={8} aria-label="AI draft" />
        )}
        {remaining !== null && <p className="mt-2 text-[11.5px] text-faint">{remaining} drafts left today.</p>}
      </Dialog>
    </>
  )
}

// Settings --------------------------------------------------------------------

const METRIC_LABEL = { revenue: 'Revenue', deals_won: 'Deals won' } as const

export function GoalsSettings() {
  const toast = useToast()
  const [period, setPeriod] = useState<ForecastPeriod>('month')
  const { data, isLoading } = useGoals(period)
  const [metric, setMetric] = useState<Goal['metric']>('revenue')
  const [target, setTarget] = useState('')

  const save = useApiMutation(
    () => api('/goals', { method: 'POST', json: { period, metric, target: Number(target) } }),
    ['goals'],
    {
      onSuccess: () => {
        setTarget('')
        toast('Goal saved')
      },
    },
  )
  const remove = useApiMutation((id: string) => api(`/goals/${id}`, { method: 'DELETE' }), ['goals'], { onSuccess: () => toast('Goal removed') })

  const goals = data?.items ?? []

  return (
    <section className="mt-10">
      <div className="flex items-center justify-between">
        <h2 className="text-[14px] font-semibold">Goals</h2>
        <PeriodToggle period={period} onChange={setPeriod} />
      </div>
      <p className="mt-1 text-[12.5px] text-muted">One target per metric and period; saving again replaces it. Actuals come from won deals.</p>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {goals.map((goal) => (
          <div key={goal.id} className="flex items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1 text-[13.5px]">
              {METRIC_LABEL[goal.metric]}
              {goal.userName ? <span className="text-muted"> · {goal.userName}</span> : null}
            </span>
            <span className="text-[12.5px] tabular-nums text-muted">
              {goal.metric === 'revenue' ? `${money(goal.actual)} / ${money(goal.target)}` : `${goal.actual} / ${goal.target}`}
            </span>
            <Button size="icon-sm" variant="ghost" aria-label="Delete goal" onClick={() => remove.mutate(goal.id)}>
              ×
            </Button>
          </div>
        ))}
        {!isLoading && goals.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No goals for this period.</p>}
      </div>

      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (target.trim()) save.mutate(undefined)
        }}
      >
        <Field label="Metric" className="w-[160px]">
          <Select value={metric} onChange={(event) => setMetric(event.target.value as Goal['metric'])}>
            <option value="revenue">Revenue</option>
            <option value="deals_won">Deals won</option>
          </Select>
        </Field>
        <Field label="Target" className="w-[180px]">
          <Input type="number" min={0} value={target} onChange={(event) => setTarget(event.target.value)} placeholder={metric === 'revenue' ? '50000' : '4'} />
        </Field>
        <Button variant="primary" type="submit" loading={save.isPending} disabled={!target.trim()}>
          Save goal
        </Button>
        {save.error && <p className="text-[12.5px] text-danger">{save.error.message}</p>}
      </form>
    </section>
  )
}

export function ShareLinksSettings() {
  const toast = useToast()
  const { data, isLoading } = useShareLinks()
  const revoke = useApiMutation((id: string) => api(`/share-links/${id}`, { method: 'DELETE' }), ['share-links'], {
    onSuccess: () => toast('Link revoked'),
  })

  const links = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Share links</h2>
      <p className="mt-1 text-[12.5px] text-muted">
        Created from a deal or company with the Share button. The URL is shown once there; only its hash is stored, so it cannot be recovered here.
      </p>
      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {links.map((link: ShareLink) => (
          <div key={link.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{link.entityLabel ?? `${link.entityType} link`}</span>
              <span className="block text-[12px] text-faint">
                {link.entityType} · created {relativeTime(link.createdAt)} · expires {new Date(link.expiresAt).toLocaleDateString()}
              </span>
            </span>
            <Badge tone={link.revokedAt ? 'neutral' : 'success'}>{link.revokedAt ? 'Revoked' : 'Live'}</Badge>
            {!link.revokedAt && (
              <Button size="sm" onClick={() => revoke.mutate(link.id)}>
                Revoke
              </Button>
            )}
          </div>
        ))}
        {!isLoading && links.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No links yet.</p>}
      </div>
    </section>
  )
}

export function WebhooksSettings() {
  const toast = useToast()
  const { data, isLoading } = useWebhooks()
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<string[]>(['deal.created', 'deal.updated'])
  const [secret, setSecret] = useState<string | null>(null)

  const create = useApiMutation(
    () => api<{ webhook: Webhook & { secret?: string } }>('/webhooks', { method: 'POST', json: { url, events } }),
    ['webhooks'],
    {
      onSuccess: (result) => {
        setUrl('')
        setSecret(result.webhook.secret ?? null)
        toast('Webhook created')
      },
    },
  )
  const toggle = useApiMutation((hook: Webhook) => api(`/webhooks/${hook.id}`, { method: 'PATCH', json: { active: !hook.active } }), ['webhooks'])
  const test = useApiMutation((id: string) => api(`/webhooks/${id}/test`, { method: 'POST' }), [], {
    onSuccess: () => toast('Test queued — it is delivered by the next 15-minute job'),
  })
  const remove = useApiMutation((id: string) => api(`/webhooks/${id}`, { method: 'DELETE' }), ['webhooks'], { onSuccess: () => toast('Webhook deleted') })

  const hooks = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Webhooks</h2>
      <p className="mt-1 text-[12.5px] text-muted">
        POSTs JSON to your https endpoint with an <code className="font-mono text-[12px]">X-CRM-Signature: sha256=…</code> HMAC header. Deliveries queue
        and retry three times with backoff.
      </p>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {hooks.map((hook) => (
          <div key={hook.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{hook.url}</span>
              <span className="block truncate text-[12px] text-faint">{hook.events.join(', ')}</span>
            </span>
            <Badge tone={hook.active ? 'success' : 'neutral'}>{hook.active ? 'Active' : 'Paused'}</Badge>
            <Button size="sm" onClick={() => test.mutate(hook.id)}>
              Test
            </Button>
            <Button size="sm" onClick={() => toggle.mutate(hook)}>
              {hook.active ? 'Pause' : 'Resume'}
            </Button>
            <Button size="sm" variant="ghost" aria-label="Delete webhook" onClick={() => remove.mutate(hook.id)}>
              ×
            </Button>
          </div>
        ))}
        {!isLoading && hooks.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No webhooks yet.</p>}
      </div>

      <form
        className="mt-3 rounded-card border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (url.trim() && events.length) create.mutate(undefined)
        }}
      >
        <Field label="Endpoint URL">
          <Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/hooks/crm" />
        </Field>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
          {WEBHOOK_EVENTS.map((event) => (
            <label key={event} className="flex items-center gap-1.5 text-[12.5px] text-muted">
              <input
                type="checkbox"
                checked={events.includes(event)}
                onChange={(element) =>
                  setEvents(element.target.checked ? [...events, event] : events.filter((item) => item !== event))
                }
              />
              {event}
            </label>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" type="submit" loading={create.isPending} disabled={!url.trim() || !events.length}>
            <WebhookIcon />
            Add webhook
          </Button>
          {create.error && <p className="text-[12.5px] text-danger">{create.error.message}</p>}
        </div>
      </form>

      <Dialog
        open={secret !== null}
        onClose={() => setSecret(null)}
        title="Signing secret"
        description="Copy this now — it is not shown again. Verify signatures with it."
        width={520}
        footer={<Button onClick={() => setSecret(null)}>Done</Button>}
      >
        <Input readOnly value={secret ?? ''} onFocus={(event) => event.currentTarget.select()} className="font-mono" />
      </Dialog>
    </section>
  )
}

export function AuditLogSettings() {
  const { data: me } = useMe()
  const { data: members } = useMembers()
  const [page, setPage] = useState(0)
  const [action, setAction] = useState('')
  const [actorId, setActorId] = useState('')

  const allowed = me?.workspace.role === 'owner' || me?.workspace.role === 'admin'
  const { data, isLoading } = useAudit({ page, action: action.trim() || undefined, actorId: actorId || undefined }, Boolean(allowed))

  if (!allowed) return null
  const items: AuditEvent[] = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Audit log</h2>
      <p className="mt-1 text-[12.5px] text-muted">Every create, update and delete, newest first. Owners and admins only.</p>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Field label="Action" className="w-[200px]">
          <Input
            value={action}
            onChange={(event) => {
              setAction(event.target.value)
              setPage(0)
            }}
            placeholder="deal."
          />
        </Field>
        <Field label="Actor" className="w-[220px]">
          <Select
            value={actorId}
            onChange={(event) => {
              setActorId(event.target.value)
              setPage(0)
            }}
          >
            <option value="">Anyone</option>
            {(members?.items ?? []).map((member) => (
              <option key={member.id} value={member.id}>
                {member.name ?? member.email ?? member.id}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="mt-3 overflow-hidden rounded-card border border-line">
        <table className="w-full text-left text-[13px]">
          <thead className="bg-surface-2 text-[12px] text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Actor</th>
              <th className="px-3 py-2 font-medium">Action</th>
              <th className="px-3 py-2 font-medium">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {isLoading && (
              <tr>
                <td className="px-3 py-3" colSpan={4}>
                  <Skeleton className="h-6" />
                </td>
              </tr>
            )}
            {items.map((event) => (
              <tr key={event.id}>
                <td className="whitespace-nowrap px-3 py-2 text-faint">{relativeTime(event.createdAt)}</td>
                <td className="px-3 py-2">{event.actorName ?? 'System'}</td>
                <td className="px-3 py-2 font-mono text-[12px]">{event.action}</td>
                <td className="px-3 py-2 text-muted">
                  {event.targetType ?? '—'}
                  {event.targetId ? <span className="text-faint"> · {event.targetId.slice(0, 8)}</span> : null}
                </td>
              </tr>
            ))}
            {!isLoading && items.length === 0 && (
              <tr>
                <td className="px-3 py-6 text-center text-[12.5px] text-faint" colSpan={4}>
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="size-3.5" /> Nothing matches.
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex items-center justify-between text-[12.5px] text-muted">
        <span>{data ? `${data.total} events` : ''}</span>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>
            Newer
          </Button>
          <Button size="sm" disabled={!data?.hasMore} onClick={() => setPage((value) => value + 1)}>
            Older
          </Button>
        </div>
      </div>
    </section>
  )
}
