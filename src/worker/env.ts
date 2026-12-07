import type { Identity } from './identity'
import type { WorkspaceRef } from './tenancy'
import type { WorkspaceUser } from '../shared/types'

/**
 * Workers AI, as much of it as this project uses. Declared structurally so the
 * code type-checks with or without the Workers AI type package installed.
 */
/**
 * Both shapes Workers AI returns for text generation: the classic `response`
 * string and the OpenAI-style `choices[].message.content` used by the newer
 * catalog models.
 */
export interface AiResult {
  response?: string
  choices?: { message?: { content?: string | null } }[]
}

export interface AiBinding {
  run(
    model: string,
    input: {
      messages: { role: 'system' | 'user'; content: string }[]
      /** The catalog replaced `max_tokens` with this key on newer models. */
      max_completion_tokens?: number
      /** Some catalog models reason before answering unless this is off. */
      chat_template_kwargs?: { enable_thinking?: boolean }
    },
  ): Promise<AiResult>
}

export interface Env {
  ASSETS: Fetcher
  // Optional so the app can explain what is missing instead of crashing.
  DB?: D1Database
  FILES?: R2Bucket
  /** Firebase project the ID tokens must belong to. */
  FIREBASE_PROJECT_ID?: string
  /** KV cache for Google's public signing keys; required outside the emulator. */
  PUBLIC_JWK_CACHE_KV?: KVNamespace
  /** Set only for local development against the Firebase Auth emulator. */
  FIREBASE_AUTH_EMULATOR_HOST?: string
  /** Stable identity for this deployment, used in logs and `/api/health`. */
  INSTANCE_ID?: string
  /** Optional JSON POST endpoint that receives error reports. */
  ERROR_REPORT_WEBHOOK?: string
  /** Transactional email. Without either key, mail is drafted and never sent. */
  BREVO_API_KEY?: string
  RESEND_API_KEY?: string
  /** Verified sender address; providers reject a bare address mismatch. */
  EMAIL_FROM?: string
  /** Optional Workers AI binding. Missing means AI drafting is unavailable. */
  AI?: AiBinding
  /**
   * CSV of operator emails. The only source of the platform role: bootstrapping
   * matches these to existing `users` rows and inserts `platform_admins` rows.
   * No route can grant the role.
   */
  SUPERADMIN_EMAILS?: string
  /** Optional CSV of IPs/CIDRs allowed to reach /api/platform/* at all. */
  PLATFORM_IP_ALLOWLIST?: string
  /** 'true' additionally requires a second factor claim on the operator token. */
  FIREBASE_REQUIRE_MFA?: string
}

export type Variables = {
  /** The signed-in person, verified from a Firebase ID token. */
  identity: Identity
  /** The same person in the legacy `sub` shape the UI already consumes. */
  user: WorkspaceUser
  /** Active workspace resolved server-side from the membership table. */
  workspace: WorkspaceRef
  db: D1Database
  requestId: string
}

export type AppContext = { Bindings: Env; Variables: Variables }
