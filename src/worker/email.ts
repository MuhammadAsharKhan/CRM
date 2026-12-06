// Transactional email: one provider call when a key is configured, and a draft
// the UI can hand to the user's mail client when it is not. Nothing here blocks a
// request on delivery — a provider failure comes back as `sent: false`.

import type { MergeContext } from '../shared/email'
import type { Env } from './env'

export interface OutgoingEmail {
  to: string
  subject: string
  text: string
  html: string
}

export type SendResult = { sent: true; provider: 'brevo' | 'resend' } | { sent: false; reason: string }

/** Which provider this deployment has a key for, if any. */
export function emailProvider(env: Env): 'brevo' | 'resend' | null {
  if (env.BREVO_API_KEY) return 'brevo'
  if (env.RESEND_API_KEY) return 'resend'
  return null
}

/**
 * Sends through the configured provider with a 5s timeout. Failures are returned,
 * never thrown: a cadence step must not strand an enrollment because a mailbox
 * provider is briefly down.
 */
export async function sendEmail(env: Env, email: OutgoingEmail): Promise<SendResult> {
  const provider = emailProvider(env)
  if (!provider) return { sent: false, reason: 'No email provider is configured.' }

  const from = env.EMAIL_FROM ?? 'CRM <noreply@example.com>'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response =
      provider === 'brevo'
        ? await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'api-key': env.BREVO_API_KEY ?? '' },
            body: JSON.stringify({
              sender: parseFrom(from),
              to: [{ email: email.to }],
              subject: email.subject,
              htmlContent: email.html,
              textContent: email.text,
            }),
            signal: controller.signal,
          })
        : await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${env.RESEND_API_KEY ?? ''}` },
            body: JSON.stringify({ from, to: email.to, subject: email.subject, html: email.html, text: email.text }),
            signal: controller.signal,
          })
    if (!response.ok) return { sent: false, reason: `The provider answered ${response.status}.` }
    return { sent: true, provider }
  } catch {
    return { sent: false, reason: 'The provider could not be reached.' }
  } finally {
    clearTimeout(timer)
  }
}

/** `Name <address>` → Brevo's `{ name, email }`; a bare address keeps no name. */
function parseFrom(from: string): { name?: string; email: string } {
  const match = /^(.*)<([^>]+)>$/.exec(from.trim())
  if (!match) return { email: from.trim() }
  return { name: match[1].trim().replace(/^"|"$/g, '') || undefined, email: match[2].trim() }
}

/** A `mailto:` URL the browser can open when no provider is configured. */
export function mailtoDraft(to: string, subject: string, text: string): string {
  const query = new URLSearchParams({ subject, body: text })
  return `mailto:${encodeURIComponent(to)}?${query.toString()}`
}

/**
 * The merge values for one send: the contact, its company, the deal (when one is
 * attached) and the record's assignee as `owner_name`.
 */
export async function mergeContextFor(
  db: D1Database,
  workspaceId: string,
  ids: { contactId?: string | null; dealId?: string | null },
  myName: string,
): Promise<Partial<MergeContext>> {
  const context: Partial<MergeContext> = { my_name: myName }
  if (ids.contactId) {
    const contact = await db
      .prepare(
        `SELECT c.first_name, c.last_name, c.assignee_id, co.name AS company_name
         FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.workspace_id = c.workspace_id
         WHERE c.workspace_id = ? AND c.id = ?`,
      )
      .bind(workspaceId, ids.contactId)
      .first<{ first_name: string; last_name: string; assignee_id: string | null; company_name: string | null }>()
    if (contact) {
      context.first_name = contact.first_name ?? ''
      context.last_name = contact.last_name ?? ''
      context.company = contact.company_name ?? ''
      if (contact.assignee_id) context.owner_name = await memberName(db, workspaceId, contact.assignee_id)
    }
  }
  if (ids.dealId) {
    const deal = await db
      .prepare(`SELECT title, value, assignee_id FROM deals WHERE workspace_id = ? AND id = ?`)
      .bind(workspaceId, ids.dealId)
      .first<{ title: string; value: number; assignee_id: string | null }>()
    if (deal) {
      context.deal_title = deal.title
      context.deal_value = String(Math.round(Number(deal.value ?? 0)))
      if (!context.owner_name && deal.assignee_id) context.owner_name = await memberName(db, workspaceId, deal.assignee_id)
    }
  }
  return context
}

/** Display name of one member, or '' when they are gone. */
export async function memberName(db: D1Database, workspaceId: string, userId: string): Promise<string> {
  const row = await db
    .prepare(
      `SELECT COALESCE(NULLIF(u.name, ''), NULLIF(u.email, ''), 'A teammate') AS name
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND m.user_id = ?`,
    )
    .bind(workspaceId, userId)
    .first<{ name: string }>()
  return row?.name ?? ''
}
