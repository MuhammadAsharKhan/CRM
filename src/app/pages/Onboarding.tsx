import { ArrowLeft, ArrowRight, Check, Loader2, Plus, Trash2, Users } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'

import type { Me, Role } from '../../shared/types'
import { ApiError, api, useMe } from '../lib/api'
import { FreePlanSummary } from '../components/Usage'
import { useToast } from '../components/ui'

type Invite = { email: string; role: Role }

/** A usable timezone list even where `Intl.supportedValuesOf` is unavailable. */
const FALLBACK_ZONES = [
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Lisbon',
  'Europe/Madrid',
  'Europe/Warsaw',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
]

function timezoneOptions(current: string): string[] {
  let zones: string[] = FALLBACK_ZONES
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone')
    if (supported?.length) zones = supported
  } catch {
    /* keep the fallback */
  }
  return zones.includes(current) ? zones : [current, ...zones]
}

function suggestName(me: Me | undefined): string {
  if (!me) return ''
  const first = me.user.name?.trim().split(/\s+/)[0]
  if (first) return `${first}'s workspace`
  const local = me.user.email?.split('@')[0]?.replace(/[._-]+/g, ' ').trim()
  if (local) {
    const capitalised = local.charAt(0).toUpperCase() + local.slice(1)
    return `${capitalised}'s workspace`
  }
  return 'My workspace'
}

const STEPS = ['Workspace', 'Sample data', 'Teammates']

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-fg' : 'bg-line-strong'}`}
    >
      <span
        className={`absolute top-0.5 size-5 rounded-full bg-white shadow-sm transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`}
      />
    </button>
  )
}

export function Onboarding() {
  const me = useMe()
  const navigate = useNavigate()
  const toast = useToast()
  const [step, setStep] = useState(0)
  const [name, setName] = useState<string | null>(null)
  const [timezone, setTimezone] = useState<string | null>(null)
  const [sampleData, setSampleData] = useState(true)
  const [invites, setInvites] = useState<Invite[]>([{ email: '', role: 'member' }])
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  // Prefill once the profile arrives: the name from the account, the zone from
  // the workspace (which the Worker initialised from the browser's own zone).
  useEffect(() => {
    if (me.data && name === null) setName(suggestName(me.data))
    if (me.data && timezone === null) setTimezone(me.data.workspace.timezone)
  }, [me.data, name, timezone])

  const zones = useMemo(() => timezoneOptions(timezone ?? 'UTC'), [timezone])

  if (me.isLoading) {
    return (
      <div className="grid h-full place-items-center bg-bg" role="status" aria-label="Loading your account">
        <Loader2 className="size-5 animate-spin text-faint" aria-hidden />
      </div>
    )
  }

  if (me.error || !me.data) {
    return (
      <div className="grid h-full place-items-center bg-bg px-5">
        <div className="max-w-sm text-center">
          <h1 className="text-[18px] font-semibold">We could not load your account</h1>
          <p className="mt-2 text-[13.5px] text-muted">{me.error?.message ?? 'Try reloading the page.'}</p>
        </div>
      </div>
    )
  }

  const currentName = name ?? suggestName(me.data)
  const currentZone = timezone ?? me.data.workspace.timezone
  const filledInvites = invites.filter((invite) => invite.email.trim())

  const next = () => {
    if (step === 0 && !currentName.trim()) {
      setFields({ name: 'Give your workspace a name.' })
      return
    }
    setFields({})
    setError(null)
    setStep((value) => Math.min(STEPS.length - 1, value + 1))
  }

  const finish = async () => {
    setSaving(true)
    setError(null)
    setFields({})
    try {
      await api('/workspace/provision', {
        method: 'POST',
        json: {
          name: currentName.trim(),
          timezone: currentZone,
          sampleData,
          invites: filledInvites.map((invite) => ({ email: invite.email.trim(), role: invite.role })),
        },
      })
      await me.refetch()
      toast('Workspace ready')
      navigate('/overview', { replace: true })
    } catch (caught) {
      if (caught instanceof ApiError) {
        setFields(caught.fields ?? {})
        setError(caught.message)
        // A field error on step 1 sends the person back to it.
        if (caught.fields?.name || caught.fields?.timezone) setStep(0)
        if (caught.fields?.invites) setStep(2)
      } else {
        setError(caught instanceof Error ? caught.message : 'Could not finish setup.')
      }
    } finally {
      setSaving(false)
    }
  }

  const field = (key: string) =>
    fields[key] ? <p className="text-[12px] text-danger">{fields[key]}</p> : null

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full max-w-[620px] flex-col px-5 py-8 sm:px-6 sm:py-12">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-[10px] bg-fg text-white">
            <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
              <circle cx="9" cy="9" r="3.2" />
              <path d="M3.5 19c.8-3.6 3.2-5.5 5.5-5.5s4.7 1.9 5.5 5.5z" />
              <circle cx="17" cy="8" r="2.2" />
              <path d="M14 14.5c.5-2 1.8-3 3-3s2.5 1 3 3z" />
            </svg>
          </span>
          <span className="text-[15px] font-semibold tracking-tight">Trellis</span>
        </div>

        <ol className="mt-8 flex items-center gap-2" aria-label="Setup progress">
          {STEPS.map((label, index) => (
            <li key={label} className="flex flex-1 flex-col gap-1.5">
              <span
                className={`h-1 rounded-full transition-colors ${index <= step ? 'bg-fg' : 'bg-line-strong'}`}
                aria-hidden
              />
              <span className={`text-[11.5px] font-medium ${index === step ? 'text-fg' : 'text-muted'}`}>
                {index + 1}. {label}
              </span>
            </li>
          ))}
        </ol>

        <div className="mt-7 rounded-card border border-line bg-surface p-5 shadow-card sm:p-7">
          {step === 0 && (
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">Name your workspace</h1>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                This is what your team sees in the sidebar. You can rename it later in Settings.
              </p>
              <div className="mt-5 flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="workspace-name" className="text-[13px] font-medium">
                    Workspace name
                  </label>
                  <input
                    id="workspace-name"
                    value={currentName}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={60}
                    autoFocus
                    className="h-10 w-full rounded-control border border-line-strong bg-surface px-3 text-[13.5px] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                  />
                  {field('name')}
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="workspace-timezone" className="text-[13px] font-medium">
                    Timezone
                  </label>
                  <select
                    id="workspace-timezone"
                    value={currentZone}
                    onChange={(event) => setTimezone(event.target.value)}
                    className="h-10 w-full rounded-control border border-line-strong bg-surface px-3 text-[13.5px] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                  >
                    {zones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                  <p className="text-[12px] text-muted">Month boundaries and due dates follow this calendar.</p>
                  {field('timezone')}
                </div>
              </div>
              <FreePlanSummary />
            </div>
          )}

          {step === 1 && (
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">Start with sample data?</h1>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                Eight companies, twenty-two contacts and a pipeline of deals so the dashboard, board
                and charts have something to show. Clearing it takes one click.
              </p>
              <div className="mt-5 flex items-center gap-4 rounded-control border border-line bg-surface-2/60 p-4">
                <span className="grid size-9 place-items-center rounded-tile bg-surface text-muted">
                  <Check className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">Sample workspace</span>
                  <span className="block text-[12px] text-muted">Clearing it later removes every record, not you.</span>
                </span>
                <Switch checked={sampleData} onChange={setSampleData} label="Start with sample data" />
              </div>
              <p className="mt-3 text-[12px] text-muted">
                {sampleData
                  ? 'You will land on a populated dashboard.'
                  : 'Your workspace starts empty, with just the structure.'}
              </p>
              {field('sampleData')}
            </div>
          )}

          {step === 2 && (
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">Invite your teammates</h1>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                Optional. Each person gets a single-use link that expires in a week. You can invite
                more later from Settings.
              </p>
              <div className="mt-5 flex flex-col gap-2">
                {invites.map((invite, index) => (
                  <div key={index} className="flex flex-col gap-2 sm:flex-row">
                    <label className="sr-only" htmlFor={`invite-${index}`}>
                      Teammate email {index + 1}
                    </label>
                    <input
                      id={`invite-${index}`}
                      type="email"
                      value={invite.email}
                      onChange={(event) =>
                        setInvites((list) => list.map((item, i) => (i === index ? { ...item, email: event.target.value } : item)))
                      }
                      placeholder="teammate@company.com"
                      className="h-10 min-w-0 flex-1 rounded-control border border-line-strong bg-surface px-3 text-[13.5px] placeholder:text-faint focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                    />
                    <div className="flex gap-2">
                      <label className="sr-only" htmlFor={`invite-role-${index}`}>
                        Role for teammate {index + 1}
                      </label>
                      <select
                        id={`invite-role-${index}`}
                        value={invite.role}
                        onChange={(event) =>
                          setInvites((list) =>
                            list.map((item, i) => (i === index ? { ...item, role: event.target.value as Role } : item)),
                          )
                        }
                        className="h-10 w-[120px] rounded-control border border-line-strong bg-surface px-2.5 text-[13px] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                      >
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        type="button"
                        aria-label={`Remove teammate ${index + 1}`}
                        onClick={() => setInvites((list) => (list.length === 1 ? [{ email: '', role: 'member' }] : list.filter((_, i) => i !== index)))}
                        className="grid size-10 shrink-0 place-items-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {invites.length < 5 && (
                <button
                  type="button"
                  onClick={() => setInvites((list) => [...list, { email: '', role: 'member' }])}
                  className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-[13px] font-medium transition-colors hover:bg-surface-2"
                >
                  <Plus className="size-4" aria-hidden />
                  Add another
                </button>
              )}
              {field('invites')}
              <p className="mt-4 flex items-start gap-1.5 text-[12px] text-muted">
                <Users className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {filledInvites.length
                  ? `${filledInvites.length} invitation${filledInvites.length === 1 ? '' : 's'} will be created when you finish.`
                  : 'You can skip this and invite people later.'}
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 rounded-control bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
              {error}
            </p>
          )}

          <div className="mt-7 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => (step === 0 ? navigate('/overview') : setStep(step - 1))}
              className="inline-flex h-9 items-center gap-1.5 rounded-control px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <ArrowLeft className="size-4" aria-hidden />
              {step === 0 ? 'Skip' : 'Back'}
            </button>
            {step < STEPS.length - 1 ? (
              <button
                type="button"
                onClick={next}
                className="inline-flex h-10 items-center gap-1.5 rounded-control bg-fg px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-[#26262c]"
              >
                Continue
                <ArrowRight className="size-4" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void finish()}
                disabled={saving}
                className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-[#26262c] disabled:opacity-60"
              >
                {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}
                Finish setup
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
