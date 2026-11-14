import type { WorkspaceUser } from '../shared/types'

export interface Env {
  ASSETS: Fetcher
  // Optional so the app can explain what is missing instead of crashing.
  DB?: D1Database
  FILES?: R2Bucket
  /** Stable identity for this deployment, used in logs and `/api/health`. */
  INSTANCE_ID?: string
  /** Optional JSON POST endpoint that receives error reports. */
  ERROR_REPORT_WEBHOOK?: string
}

export type Variables = {
  user: WorkspaceUser
  db: D1Database
  requestId: string
}

export type AppContext = { Bindings: Env; Variables: Variables }
