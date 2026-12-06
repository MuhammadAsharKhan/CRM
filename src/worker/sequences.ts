// Cadence helpers shared by the routes and the cron job.

export interface EnrollmentFilter {
  contactId?: string | null
  dealId?: string | null
}

/**
 * Stops every live enrollment for a contact and/or deal. Called when a contact
 * replies, when a deal closes, and when somebody stops an enrollment by hand.
 * One UPDATE per criterion keeps the write count flat.
 */
export async function stopEnrollments(
  db: D1Database,
  workspaceId: string,
  filter: EnrollmentFilter,
  reason: string,
  at = Date.now(),
): Promise<void> {
  if (filter.contactId) {
    await db
      .prepare(
        `UPDATE sequence_enrollments SET status = 'stopped', stopped_reason = ?, next_run_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND contact_id = ? AND status = 'active'`,
      )
      .bind(reason, at, workspaceId, filter.contactId)
      .run()
  }
  if (filter.dealId) {
    await db
      .prepare(
        `UPDATE sequence_enrollments SET status = 'stopped', stopped_reason = ?, next_run_at = NULL, updated_at = ?
         WHERE workspace_id = ? AND deal_id = ? AND status = 'active'`,
      )
      .bind(reason, at, workspaceId, filter.dealId)
      .run()
  }
}

export interface StepRow {
  id: string
  position: number
  delay_days: number
  template_id: string | null
  create_task: number
}

/** The steps of one cadence, in order. */
export async function stepsFor(db: D1Database, sequenceId: string): Promise<StepRow[]> {
  const rows = await db
    .prepare(
      `SELECT ss.id, ss.position, ss.delay_days, ss.template_id, ss.create_task
       FROM sequence_steps ss JOIN sequences s ON s.id = ss.sequence_id AND s.workspace_id = ss.workspace_id
       WHERE ss.sequence_id = ? ORDER BY ss.position ASC`,
    )
    .bind(sequenceId)
    .all<StepRow>()
  return rows.results
}

/** A stage key that means the deal is closed, so a cadence should stop. */
export const CLOSED_STAGES = ['won', 'lost']
