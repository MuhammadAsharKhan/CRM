// Public share links. The URL carries a random token; the database keeps only
// its SHA-256 hash, so a dump of `share_links` cannot be replayed. The public
// payload is built from an explicit field list: no emails, no phones and no
// activity notes ever reach a share page.

import type { ShareEntityType } from '../shared/types'

/** A fresh, URL-safe token: 24 random bytes, base64url without padding. */
export function newShareToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export async function hashShareToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface SharePayload {
  entityType: ShareEntityType
  workspace: { name: string }
  expiresAt: number
  deal?: Record<string, unknown>
  company?: Record<string, unknown>
}

interface ShareDealRow {
  title: string
  value: number
  stage: string
  stage_label: string | null
  close_date: string | null
  next_step: string | null
  updated_at: number
  company_name: string | null
  contact_name: string | null
}

/**
 * The read-only payload for one shared record, or null when the id does not
 * belong to that workspace (a share link is bound to the workspace that made it).
 */
export async function sharePayload(
  db: D1Database,
  workspaceId: string,
  entityType: ShareEntityType,
  entityId: string,
): Promise<SharePayload | null> {
  const workspace = await db.prepare(`SELECT name FROM workspaces WHERE id = ?`).bind(workspaceId).first<{ name: string }>()
  if (!workspace) return null

  if (entityType === 'deal') {
    const deal = await db
      .prepare(
        `SELECT d.title, d.value, d.stage, d.close_date, d.next_step, d.updated_at,
           co.name AS company_name,
           CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
           (SELECT label FROM pipeline_stages ps WHERE ps.pipeline_id = d.pipeline_id AND ps.key = d.stage LIMIT 1) AS stage_label
         FROM deals d
         LEFT JOIN companies co ON co.id = d.company_id AND co.workspace_id = d.workspace_id
         LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.workspace_id = d.workspace_id
         WHERE d.workspace_id = ? AND d.id = ? AND d.deleted_at IS NULL`,
      )
      .bind(workspaceId, entityId)
      .first<ShareDealRow>()
    if (!deal) return null
    return {
      entityType: 'deal',
      workspace: { name: workspace.name },
      expiresAt: 0,
      deal: {
        title: deal.title,
        value: Number(deal.value) || 0,
        stage: deal.stage,
        stageLabel: deal.stage_label ?? deal.stage,
        closeDate: deal.close_date,
        nextStep: deal.next_step,
        companyName: deal.company_name,
        contactName: deal.contact_name,
        updatedAt: Number(deal.updated_at),
      },
    }
  }

  const company = await db
    .prepare(`SELECT name, domain, industry, size, location, hue, updated_at FROM companies WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`)
    .bind(workspaceId, entityId)
    .first<{ name: string; domain: string | null; industry: string | null; size: string | null; location: string | null; hue: number; updated_at: number }>()
  if (!company) return null

  const deals = await db
    .prepare(
      `SELECT d.title, d.value, d.stage, d.close_date,
         (SELECT label FROM pipeline_stages ps WHERE ps.pipeline_id = d.pipeline_id AND ps.key = d.stage LIMIT 1) AS stage_label
       FROM deals d WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.company_id = ? AND d.stage NOT IN ('won', 'lost')
       ORDER BY d.value DESC LIMIT 20`,
    )
    .bind(workspaceId, entityId)
    .all<{ title: string; value: number; stage: string; close_date: string | null; stage_label: string | null }>()

  const people = await db
    .prepare(
      `SELECT c.first_name, c.last_name, c.title FROM contacts c
       WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND c.company_id = ? ORDER BY c.first_name ASC LIMIT 50`,
    )
    .bind(workspaceId, entityId)
    .all<{ first_name: string; last_name: string; title: string | null }>()

  return {
    entityType: 'company',
    workspace: { name: workspace.name },
    expiresAt: 0,
    company: {
      name: company.name,
      domain: company.domain,
      industry: company.industry,
      size: company.size,
      location: company.location,
      hue: Number(company.hue) || 0,
      updatedAt: Number(company.updated_at),
      openDeals: deals.results.map((deal) => ({
        title: deal.title,
        value: Number(deal.value) || 0,
        stage: deal.stage,
        stageLabel: deal.stage_label ?? deal.stage,
        closeDate: deal.close_date,
      })),
      contacts: people.results.map((person) => ({
        name: `${person.first_name} ${person.last_name}`.trim(),
        title: person.title,
      })),
    },
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

/** The server-rendered share page. No scripts, no session, no internal notes. */
export function renderSharePage(payload: SharePayload): string {
  const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`
  const row = (label: string, value: string) =>
    `<div class="row"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`

  const body =
    payload.entityType === 'deal'
      ? (() => {
          const deal = payload.deal as Record<string, unknown>
          return `
            <p class="eyebrow">Deal</p>
            <h1>${escapeHtml(String(deal.title))}</h1>
            ${row('Value', money(Number(deal.value)))}
            ${row('Stage', String(deal.stageLabel))}
            ${deal.companyName ? row('Company', String(deal.companyName)) : ''}
            ${deal.contactName ? row('Contact', String(deal.contactName)) : ''}
            ${deal.closeDate ? row('Expected close', String(deal.closeDate)) : ''}
            ${deal.nextStep ? row('Next step', String(deal.nextStep)) : ''}`
        })()
      : (() => {
          const company = payload.company as Record<string, unknown>
          const deals = company.openDeals as { title: string; value: number; stageLabel: string; closeDate: string | null }[]
          const people = company.contacts as { name: string; title: string | null }[]
          return `
            <p class="eyebrow">Company</p>
            <h1>${escapeHtml(String(company.name))}</h1>
            ${company.domain ? row('Website', String(company.domain)) : ''}
            ${company.industry ? row('Industry', String(company.industry)) : ''}
            ${company.location ? row('Location', String(company.location)) : ''}
            <h2>Open deals (${deals.length})</h2>
            ${deals.length ? `<ul>${deals.map((deal) => `<li><strong>${escapeHtml(deal.title)}</strong> · ${escapeHtml(money(deal.value))} · ${escapeHtml(deal.stageLabel)}</li>`).join('')}</ul>` : '<p class="muted">None right now.</p>'}
            <h2>People (${people.length})</h2>
            ${people.length ? `<ul>${people.map((person) => `<li>${escapeHtml(person.name)}${person.title ? ` · ${escapeHtml(person.title)}` : ''}</li>`).join('')}</ul>` : '<p class="muted">None right now.</p>'}`
        })()

  const expires = payload.expiresAt ? new Date(payload.expiresAt).toLocaleDateString('en-US', { dateStyle: 'medium' }) : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(String((payload.entityType === 'deal' ? (payload.deal as Record<string, unknown>).title : (payload.company as Record<string, unknown>).name) ?? 'Shared record'))}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: #f6f6f8; color: #18181c; }
  main { max-width: 620px; margin: 40px auto; padding: 28px; background: #fff; border: 1px solid #e6e6ec; border-radius: 16px; }
  .eyebrow { margin: 0; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: #6f6f7c; }
  h1 { margin: 6px 0 20px; font-size: 26px; letter-spacing: -0.02em; }
  h2 { margin: 24px 0 8px; font-size: 14px; }
  .row { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid #eeeef3; font-size: 14px; }
  .label { color: #6f6f7c; }
  .value { text-align: right; font-weight: 500; }
  ul { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.7; }
  .muted { color: #6f6f7c; font-size: 14px; }
  footer { margin-top: 28px; font-size: 12px; color: #8a8a97; }
</style>
</head>
<body>
<main>
${body}
<footer>${escapeHtml(payload.workspace.name)} · read-only share link${expires ? ` · expires ${escapeHtml(expires)}` : ''}</footer>
</main>
</body>
</html>`
}
