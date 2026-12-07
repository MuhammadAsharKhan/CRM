import { Hono } from 'hono'

import { privateJson } from '../auth'
import { mapAuditEvent } from '../db'
import type { AppContext } from '../env'
import { forbidUnless } from '../permissions'
import { pageOf, readPaging } from '../../shared/pagination'

/**
 * The workspace audit log. Owners and admins only: it names every actor and
 * what they changed, so a member should not be able to read their colleagues'
 * history. Filters are by actor and by action prefix.
 */
export const auditRoutes = new Hono<AppContext>()

auditRoutes.get('/', async (c) => {
  const denied = forbidUnless(c, 'manage_audit')
  if (denied) return denied

  const params = new URL(c.req.url).searchParams
  const paging = readPaging(params)
  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  const where: string[] = []
  const binds: unknown[] = [workspaceId]
  const actorId = params.get('actorId')
  if (actorId) {
    where.push('a.actor_id = ?')
    binds.push(actorId)
  }
  const action = (params.get('action') ?? '').trim()
  if (action) {
    // A prefix match keeps "deals" or "deal." useful without a second filter.
    where.push('a.action LIKE ?')
    binds.push(`${action.replace(/[%_]/g, '')}%`)
  }

  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT a.*, COALESCE(NULLIF(u.name, ''), NULLIF(u.email, '')) AS actor_name
         FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.workspace_id = ?${where.length ? ` AND ${where.join(' AND ')}` : ''}
         ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, paging.pageSize, paging.offset),
    db
      .prepare(`SELECT COUNT(*) AS n FROM audit_events a WHERE a.workspace_id = ?${where.length ? ` AND ${where.join(' AND ')}` : ''}`)
      .bind(...binds),
  ])

  const total = Number((count.results[0] as { n: number }).n)
  const items = (rows.results as Record<string, unknown>[]).map(mapAuditEvent)
  return privateJson(c, pageOf(items, total, paging))
})
