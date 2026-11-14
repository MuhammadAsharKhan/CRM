import type { Identity } from './identity'
import type { WorkspaceRef } from './tenancy'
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
  /** The signed-in person, resolved by the identity provider. */
  identity: Identity
  /** The same person in the legacy `sub` shape the UI already consumes. */
  user: WorkspaceUser
  /** Active workspace resolved server-side from the membership table. */
  workspace: WorkspaceRef
  db: D1Database
  requestId: string
}

export type AppContext = { Bindings: Env; Variables: Variables }
