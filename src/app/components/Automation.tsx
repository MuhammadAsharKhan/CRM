import { Bell, Mail, Send, Workflow } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { api, useApiMutation, useEmailTemplates, useEnrollments, useNotifications, useSequences } from '../lib/api'
import { relativeTime } from '../lib/format'
import { useHref } from '../lib/nav'
import { Badge, Button, Dialog, EmptyState, Skeleton, useToast } from './ui'
import type { EmailTemplate } from '../../shared/types'

// Email templates on a record, cadence enrollment, and the shell's notification
// bell. Every send is best-effort: without a provider key the dialog opens a
// mailto draft instead of failing the click.

type Target = { contactId?: string; dealId?: string }

type Preview = { subject: string; text: string; html: string }
type SendResult = { sent: boolean; reason?: string; subject: string; text: string; mailto: string }

export function UseTemplateButton({ contactId, dealId }: Target) {
  const { data } = useEmailTemplates()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<EmailTemplate | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)

  const templates = data?.items ?? []

  async function pick(template: EmailTemplate) {
    setChosen(template)
    setBusy(true)
    setPreview(null)
    try {
      setPreview(await api<Preview>(`/email-templates/${template.id}/preview`, { method: 'POST', json: { contactId, dealId } }))
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That template could not be rendered.')
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!chosen) return
    setBusy(true)
    try {
      const result = await api<SendResult>(`/email-templates/${chosen.id}/send`, { method: 'POST', json: { contactId, dealId } })
      if (result.sent) {
        toast('Email sent')
        setOpen(false)
      } else {
        // No provider, or delivery refused: hand the user a draft instead.
        window.location.href = result.mailto
        toast(result.reason ?? 'Opened a mail draft')
        setOpen(false)
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That email could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={!templates.length} title={templates.length ? undefined : 'Create a template in Settings first'}>
        <Mail />
        Use template
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false)
          setChosen(null)
          setPreview(null)
        }}
        title="Use a template"
        description="Previewed with this record's values, then sent or opened as a draft."
        width={560}
        footer={
          <>
            <Button
              onClick={() => {
                setOpen(false)
                setChosen(null)
                setPreview(null)
              }}
            >
              Close
            </Button>
            <Button variant="primary" loading={busy} disabled={!chosen || !preview} onClick={() => void send()}>
              <Send />
              Send
            </Button>
          </>
        }
      >
        {!templates.length ? (
          <EmptyState compact icon={<Mail />} title="No templates yet" description="Add one in Settings → Email templates." />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              {templates.map((template) => (
                <Button key={template.id} size="sm" variant={chosen?.id === template.id ? 'primary' : 'secondary'} onClick={() => void pick(template)}>
                  {template.name}
                </Button>
              ))}
            </div>
            {busy && <Skeleton className="h-24 rounded-card" />}
            {preview && (
              <div className="rounded-card border border-line p-3">
                <p className="text-[12.5px] text-faint">Subject</p>
                <p className="text-[13.5px] font-medium">{preview.subject}</p>
                <p className="mt-3 text-[12.5px] text-faint">Body</p>
                <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed">{preview.text}</p>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  )
}

export function EnrollButton({ contactId, dealId }: Target) {
  const { data } = useSequences()
  const { data: enrollments } = useEnrollments({ contactId, dealId })
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const enroll = useApiMutation(
    (sequenceId: string) => api(`/sequences/${sequenceId}/enroll`, { method: 'POST', json: { contactIds: contactId ? [contactId] : [], dealId } }),
    ['enrollments', 'contact', 'deal'],
    { onSuccess: () => setOpen(false) },
  )

  const sequences = (data?.items ?? []).filter((sequence) => sequence.active && sequence.steps.length > 0)
  const live = (enrollments?.items ?? []).filter((enrollment) => enrollment.status === 'active')
  const disabled = !contactId || !sequences.length

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={disabled} title={disabled ? 'Enroll from a contact with a cadence set up' : undefined}>
        <Workflow />
        Enroll
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Start a cadence" description="The first step runs after its delay; the 15-minute job takes it from there." width={520}>
        {live.length > 0 && (
          <p className="mb-3 text-[12.5px] text-muted">
            Already active: {live.map((enrollment) => enrollment.sequenceName ?? 'cadence').join(', ')}
          </p>
        )}
        <div className="flex flex-col gap-2">
          {sequences.map((sequence) => (
            <div key={sequence.id} className="flex items-center gap-3 rounded-control border border-line px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{sequence.name}</span>
                <span className="block text-[12px] text-faint">
                  {sequence.steps.length} {sequence.steps.length === 1 ? 'step' : 'steps'} · {sequence.activeCount ?? 0} active
                </span>
              </span>
              <Button size="sm" loading={enroll.isPending} onClick={() => enroll.mutate(sequence.id, { onSuccess: () => toast(`Enrolled in ${sequence.name}`) })}>
                Enroll
              </Button>
            </div>
          ))}
          {!sequences.length && <p className="text-[13px] text-muted">Create a cadence in Settings first.</p>}
        </div>
        {enroll.error && <p className="mt-2 text-[12.5px] text-danger">{enroll.error.message}</p>}
      </Dialog>
    </>
  )
}

/** A compact status line for the contact page and the deal drawer. */
export function EnrollmentStatus({ contactId, dealId }: Target) {
  const { data } = useEnrollments({ contactId, dealId })
  const items = (data?.items ?? []).filter((enrollment) => enrollment.status === 'active' || enrollment.status === 'paused')
  if (!items.length) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {items.map((enrollment) => (
        <Badge key={enrollment.id} tone="accent" dot>
          {enrollment.sequenceName ?? 'Cadence'} · step {enrollment.currentStep + 1}
        </Badge>
      ))}
    </span>
  )
}

/** The shell's bell: unread count, latest notifications, mark-as-read. */
export function NotificationsBell() {
  const { data } = useNotifications()
  const href = useHref()
  const [open, setOpen] = useState(false)
  const unread = data?.unread ?? 0
  const items = data?.items ?? []
  const mark = useApiMutation(
    (id?: string) => api(id ? `/notifications/${id}/read` : '/notifications/read-all', { method: 'POST' }),
    ['notifications'],
  )

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value)
          if (!open && unread > 0) mark.mutate(undefined)
        }}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        className="relative grid size-9 place-items-center rounded-control text-muted transition-colors hover:bg-raised/60 hover:text-fg"
      >
        <Bell className="size-4.5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10.5px] font-semibold leading-4 text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-40 w-[320px] rounded-card border border-line bg-surface p-2 shadow-dialog">
          <div className="flex items-center justify-between px-1.5 pb-1.5">
            <span className="text-[12.5px] font-semibold">Notifications</span>
            <Link to={href('/settings')} onClick={() => setOpen(false)} className="text-[12px] text-muted hover:text-fg">
              Settings
            </Link>
          </div>
          {items.length === 0 ? (
            <p className="px-1.5 py-4 text-center text-[12.5px] text-faint">Nothing yet.</p>
          ) : (
            <ul className="flex max-h-[320px] flex-col overflow-y-auto">
              {items.map((item) => (
                <li key={item.id}>
                  <Link
                    to={item.link ?? href('/overview')}
                    onClick={() => {
                      if (!item.readAt) mark.mutate(item.id)
                      setOpen(false)
                    }}
                    className="flex flex-col gap-0.5 rounded-control px-1.5 py-2 hover:bg-surface-2"
                  >
                    <span className="text-[13px] font-medium">{item.title}</span>
                    {item.body && <span className="line-clamp-2 text-[12px] text-muted">{item.body}</span>}
                    <span className="text-[11.5px] text-faint">{relativeTime(item.createdAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

/** The mention-aware activity body: `@[Ada](u1)` renders as a name. */
export function ActivityBody({ text }: { text: string }) {
  const parts: { text: string; mention: boolean }[] = []
  const pattern = /@\[([^\]]+)\]\(([^)]+)\)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), mention: false })
    parts.push({ text: `@${match[1]}`, mention: true })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: false })
  return (
    <>
      {parts.map((part, index) =>
        part.mention ? (
          <span key={index} className="font-medium text-accent">
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  )
}

