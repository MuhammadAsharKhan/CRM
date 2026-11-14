import type { WorkspaceUser } from '../shared/types'

export interface Env {
  ASSETS: Fetcher
  // Optional so the app can explain what is missing instead of crashing.
  DB?: D1Database
  FILES?: R2Bucket
}

export type Variables = {
  user: WorkspaceUser
  db: D1Database
}

export type AppContext = { Bindings: Env; Variables: Variables }
