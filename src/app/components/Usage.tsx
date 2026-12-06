import { Loader2 } from 'lucide-react'

import type { Usage, UsageMeter } from '../../shared/types'
import { useUsage } from '../lib/api'

const MB = 1024 * 1024
const GB = 1024 * MB

function format(meter: UsageMeter, value = meter.used): string {
  if (meter.unit === 'bytes') {
    if (value >= GB) return `${(value / GB).toFixed(value % GB === 0 ? 0 : 1)} GB`
    return `${Math.round(value / MB)} MB`
  }
  return value.toLocaleString('en-US')
}

function Bar({ label, meter, note }: { label: string; meter: UsageMeter; note?: string }) {
  const ratio = meter.limit ? meter.used / meter.limit : 0
  const full = ratio >= 1
  const near = !full && ratio >= 0.9
  const width = `${Math.min(100, Math.max(ratio > 0 ? 1.5 : 0, ratio * 100))}%`
  const fill = full ? 'bg-danger' : near ? 'bg-warning' : 'bg-accent'

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-medium">{label}</span>
        <span className="text-[12.5px] tabular-nums text-muted">
          {format(meter)} <span className="text-faint">of {format(meter, meter.limit)}</span>
        </span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={meter.limit}
        aria-valuenow={meter.used}
      >
        <div className={`h-full rounded-full transition-[width] ${fill}`} style={{ width }} />
      </div>
      {full && (
        <p className="mt-1.5 text-[12px] text-danger">Free plan limit reached — remove unused records or wait until reset.</p>
      )}
      {note && <p className="mt-1 text-[12px] text-faint">{note}</p>}
    </div>
  )
}

function Meters({ usage }: { usage: Usage }) {
  return (
    <div className="flex flex-col gap-4">
      <Bar label="Records" meter={usage.records} note="Contacts, companies and deals together." />
      <Bar label="File storage" meter={usage.storage} note="Attachments and contact photos." />
      <Bar label="Members" meter={usage.members} />
      <Bar label="AI drafts today" meter={usage.aiCalls} />
      <Bar label="Emails today" meter={usage.emails} />
      {usage.degraded && (
        <p role="status" className="rounded-control bg-warning-soft px-3 py-2 text-[12.5px] text-warning">
          The service is at its free-plan capacity for expensive work today. AI drafts, imports and email
          sending resume after the reset; everything else keeps working.
        </p>
      )}
    </div>
  )
}

/** Settings → Usage: the free-plan meters, with the reset moment. */
export function UsageSettings() {
  const usage = useUsage()

  return (
    <section className="mt-8">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[14px] font-semibold">Usage</h2>
        {usage.data && (
          <span className="text-[12px] text-faint">
            Resets at 00:00 UTC ({new Date(usage.data.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} your time)
          </span>
        )}
      </div>
      <div className="mt-3 rounded-card border border-line p-4">
        {usage.isLoading && (
          <div className="flex items-center gap-2 text-[12.5px] text-muted">
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> Reading usage…
          </div>
        )}
        {usage.error && <p className="text-[12.5px] text-danger">{usage.error.message}</p>}
        {usage.data && <Meters usage={usage.data} />}
      </div>
    </section>
  )
}

/** The one-time limits panel on the onboarding's first step. */
export function FreePlanSummary() {
  const usage = useUsage()
  if (!usage.data) return null
  const { records, members, storage, aiCalls, emails } = usage.data
  return (
    <p className="mt-4 rounded-control bg-surface-2/60 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
      This is a free workspace: up to {format(records, records.limit)} records, {format(members, members.limit)} members,{' '}
      {format(storage, storage.limit)} of files, {format(aiCalls, aiCalls.limit)} AI drafts and{' '}
      {format(emails, emails.limit)} emails a day. Usage is in Settings, and caps reset at 00:00 UTC.
    </p>
  )
}
