// Notifications: @mentions become rows the shell polls for, and the cadence and
// rotting jobs reuse the same insert helper.

import { id, now } from './db'

const MENTION = /@\[([^\]]+)\]\(([^)]+)\)/g

/** Every `@[Name](userId)` in an activity body, de-duplicated. */
export function parseMentions(body: string): string[] {
  const ids = new Set<string>()
  for (const match of body.matchAll(MENTION)) {
    const userId = match[2].trim()
    if (userId && userId.length <= 64) ids.add(userId)
  }
  return [...ids]
}

/** The body as a person reads it: `@[Ada](u1)` → `@Ada`. */
export function mentionText(body: string): string {
  return body.replace(MENTION, (_match, name: string) => `@${name}`)
}

/**
 * Creates a notification for every mentioned member who is active in this
 * workspace. The actor is never notified about their own mention, and a mention
 * of somebody outside the workspace silently produces nothing.
 */
export async function notifyMentions(
  db: D1Database,
  input: { workspaceId: string; actorId: string; actorName: string; body: string; link: string | null },
): Promise<number> {
  const mentioned = parseMentions(input.body).filter((userId) => userId !== input.actorId)
  if (!mentioned.length) return 0

  const placeholders = mentioned.map(() => '?').join(', ')
  const members = await db
    .prepare(`SELECT user_id FROM memberships WHERE workspace_id = ? AND status = 'active' AND user_id IN (${placeholders})`)
    .bind(input.workspaceId, ...mentioned)
    .all<{ user_id: string }>()
  const recipients = members.results.map((row) => row.user_id)
  if (!recipients.length) return 0

  const t = now()
  const preview = mentionText(input.body).slice(0, 240)
  await db.batch(
    recipients.map((userId) =>
      db
        .prepare(
          `INSERT INTO notifications (id, workspace_id, user_id, type, title, body, link, read_at, created_at)
           VALUES (?, ?, ?, 'mention', ?, ?, ?, NULL, ?)`,
        )
        .bind(id(), input.workspaceId, userId, `${input.actorName} mentioned you`, preview, input.link, t),
    ),
  )
  return recipients.length
}
