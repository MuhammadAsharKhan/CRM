// Email templates: the merge tags a template may use, and the one renderer both
// the preview endpoint and the cadence job call. Values are escaped before they
// are substituted, so a contact name can never inject HTML into an email.

export const MERGE_TAGS = ['first_name', 'last_name', 'company', 'deal_title', 'deal_value', 'owner_name', 'my_name'] as const
export type MergeTag = (typeof MERGE_TAGS)[number]

export type MergeContext = Record<MergeTag, string>

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

/** Replaces `{{tag}}` with the raw value; unknown tags are left alone. */
function substitute(text: string, context: Partial<MergeContext>): string {
  return text.replace(/{{\s*([a-z_]+)\s*}}/gi, (match, tag: string) => {
    const key = tag.toLowerCase() as MergeTag
    if (!(MERGE_TAGS as readonly string[]).includes(key)) return match
    return context[key] ?? ''
  })
}

/**
 * The rendered triple: a plain subject and text body (a mail client shows them
 * literally), and an HTML body built from escaped text with one <p> per blank-line
 * paragraph.
 */
export function renderEmail(template: { subject: string; body: string }, context: Partial<MergeContext>): { subject: string; text: string; html: string } {
  const subject = substitute(template.subject, context)
  const text = substitute(template.body, context)
  const html = escapeHtml(text)
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br />')}</p>`)
    .join('\n')
  return { subject, text, html }
}
