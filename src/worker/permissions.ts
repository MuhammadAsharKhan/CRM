import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'
import type { Role } from '../shared/types'

/** Everything the permission matrix decides. Mirrors docs/multiuser-design.md §5. */
export type Action =
  | 'view'
  | 'create'
  | 'update'
  | 'delete'
  | 'assign'
  | 'export'
  | 'manage_settings'
  | 'manage_members'
  | 'manage_audit'
  | 'destructive'

export interface PermissionContext {
  /** The caller created the record. */
  isSelf?: boolean
  /** The caller is the record's assignee. */
  isAssigned?: boolean
  /** Workspace record visibility, for the `assigned` mode. */
  visibility?: 'all' | 'assigned'
}

/**
 * Role capability matrix. Ownership only narrows `update`/`delete` for members,
 * and only when the caller supplies it: collection-level checks (`can('member',
 * 'delete')`, "may this role delete at all?") call it without a context, while
 * record-level checks pass `{ isSelf, isAssigned }` and get the stricter answer.
 */
const MATRIX: Record<Role, readonly Action[]> = {
  owner: ['view', 'create', 'update', 'delete', 'assign', 'export', 'manage_settings', 'manage_members', 'manage_audit', 'destructive'],
  admin: ['view', 'create', 'update', 'delete', 'assign', 'export', 'manage_settings', 'manage_members', 'manage_audit'],
  member: ['view', 'create', 'update', 'delete', 'assign'],
  viewer: ['view'],
}

export function can(role: Role, action: Action, ctx: PermissionContext = {}): boolean {
  if (!MATRIX[role]?.includes(action)) return false
  // Owners and admins see and change everything in their workspace.
  if (role === 'owner' || role === 'admin') return true

  // Members may edit or delete only what they created or are assigned to, and
  // in an `assigned`-visibility workspace members and viewers may only read
  // their own/assigned records. This narrows only when ownership is supplied.
  if (action === 'view' || action === 'update' || action === 'delete') {
    const knowsOwnership = ctx.isSelf !== undefined || ctx.isAssigned !== undefined
    if (knowsOwnership) return ctx.isSelf === true || ctx.isAssigned === true
  }
  return true
}

/** True when the role can perform the action at all, ignoring any record. */
export function roleCan(role: Role, action: Action): boolean {
  return Boolean(MATRIX[role]?.includes(action))
}

/** Row shapes the delete guards read; every record table carries one of them. */
export interface OwnershipRow {
  created_by?: string | null
  assignee_id?: string | null
  uploaded_by?: string | null
  actor_id?: string | null
}

export function ownershipOf(row: OwnershipRow, userId: string): Required<Pick<PermissionContext, 'isSelf' | 'isAssigned'>> {
  const creator = row.created_by ?? row.uploaded_by ?? row.actor_id ?? null
  return { isSelf: creator === userId, isAssigned: (row.assignee_id ?? null) === userId }
}

export function canDeleteRecord(role: Role, userId: string, row: OwnershipRow): boolean {
  return can(role, 'delete', ownershipOf(row, userId))
}

export function canUpdateRecord(role: Role, userId: string, row: OwnershipRow): boolean {
  return can(role, 'update', ownershipOf(row, userId))
}

const DENIED: Record<Action, string> = {
  view: 'You do not have access to this workspace.',
  create: 'Your role cannot create records.',
  update: 'You can only change records you created or are assigned.',
  delete: 'You can only delete records you created or are assigned.',
  assign: 'Your role cannot reassign records.',
  export: 'Your role cannot export records.',
  manage_settings: 'Only owners and admins can change workspace settings.',
  manage_members: 'Only owners and admins can manage members.',
  manage_audit: 'Only owners and admins can view the audit log.',
  destructive: 'Only the workspace owner can run this.',
}

/** Returns a ready 403 response when the role may not perform the action. */
export function forbidUnless(c: Context<AppContext>, action: Action, ctx: PermissionContext = {}) {
  if (can(c.get('workspace').role, action, ctx)) return null
  return fail(c, 'forbidden', DENIED[action], 403)
}

/** Record-level guard: a 403 for a record the caller may not change or delete. */
export function forbidRecord(c: Context<AppContext>, action: 'update' | 'delete', row: OwnershipRow) {
  return forbidUnless(c, action, ownershipOf(row, c.get('identity').userId))
}

const ACTION_BY_METHOD: Record<string, Action> = {
  GET: 'view',
  HEAD: 'view',
  POST: 'create',
  PATCH: 'update',
  PUT: 'update',
  DELETE: 'delete',
}

/**
 * Mounted once in front of every API route: the HTTP method decides the action,
 * the resolved workspace decides the role. Reads are never refused here — the
 * `assigned` visibility mode is applied as SQL predicates in Step 5.
 */
export const requirePermission: MiddlewareHandler<AppContext> = async (c, next) => {
  const action = ACTION_BY_METHOD[c.req.method] ?? 'view'
  const denial = forbidUnless(c, action)
  if (denial) return denial
  await next()
}
