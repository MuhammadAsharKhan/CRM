import { Auth, WorkersKVStoreSingle, type FirebaseIdToken, type KeyStorer } from 'firebase-auth-cloudflare-workers'

import type { Env } from './env'
import type { Identity } from './identity'

/** Thrown when the deployment has no Firebase project configured. */
export class AuthNotConfiguredError extends Error {
  constructor() {
    super('Firebase Authentication is not configured. Set FIREBASE_PROJECT_ID and the PUBLIC_JWK_CACHE_KV binding.')
    this.name = 'AuthNotConfiguredError'
  }
}

/** Thrown for any token that is missing, malformed, expired or for another project. */
export class InvalidTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidTokenError'
  }
}

export function firebaseConfigured(env: Env): boolean {
  return Boolean(env.FIREBASE_PROJECT_ID)
}

/**
 * In-memory public-key cache for the emulator, where no public keys are fetched.
 * Production always uses the KV binding so keys survive isolate restarts.
 */
class MemoryKeyStore implements KeyStorer {
  private value: string | null = null

  async get<T>(): Promise<T | null> {
    return this.value === null ? null : (JSON.parse(this.value) as T)
  }

  async put(value: string): Promise<void> {
    this.value = value
  }
}

const keyStores = new WeakMap<object, KeyStorer>()

function keyStoreFor(env: Env): KeyStorer {
  if (env.FIREBASE_AUTH_EMULATOR_HOST && !env.PUBLIC_JWK_CACHE_KV) return new MemoryKeyStore()
  if (!env.PUBLIC_JWK_CACHE_KV) throw new AuthNotConfiguredError()
  let store = keyStores.get(env.PUBLIC_JWK_CACHE_KV)
  if (!store) {
    store = WorkersKVStoreSingle.getOrInitialize('firebase-public-jwks', env.PUBLIC_JWK_CACHE_KV)
    keyStores.set(env.PUBLIC_JWK_CACHE_KV, store)
  }
  return store
}

const auths = new Map<string, Auth>()

function authFor(env: Env, projectId: string, keyStore: KeyStorer): Auth {
  const cacheKey = env.FIREBASE_AUTH_EMULATOR_HOST ? `${projectId}|emulator` : projectId
  let auth = auths.get(cacheKey)
  if (!auth) {
    auth = Auth.getOrInitialize(projectId, keyStore)
    auths.set(cacheKey, auth)
  }
  return auth
}

/**
 * Verifies the `Authorization: Bearer <id token>` header and maps the claims to
 * the identity shape the rest of the Worker uses. The provider's claims never
 * leave this module; only `Identity` does.
 */
export async function verifyFirebaseToken(request: Request, env: Env): Promise<Identity | null> {
  const header = request.headers.get('Authorization')
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) throw new InvalidTokenError('The Authorization header must use the Bearer scheme.')
  const token = match[1].trim()
  if (!token) return null
  if (!env.FIREBASE_PROJECT_ID) throw new AuthNotConfiguredError()

  let claims: FirebaseIdToken
  try {
    claims = await authFor(env, env.FIREBASE_PROJECT_ID, keyStoreFor(env)).verifyIdToken(token, false, {
      FIREBASE_AUTH_EMULATOR_HOST: env.FIREBASE_AUTH_EMULATOR_HOST,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The ID token could not be verified.'
    throw new InvalidTokenError(message)
  }

  const userId = typeof claims.sub === 'string' ? claims.sub : ''
  if (!userId) throw new InvalidTokenError('The ID token has no subject.')

  // Firebase marks a completed second-factor challenge on the `firebase` claim.
  const firebase = (claims as unknown as { firebase?: { sign_in_second_factor?: unknown } }).firebase
  return {
    userId,
    email: typeof claims.email === 'string' && claims.email ? claims.email : null,
    name: typeof claims.name === 'string' && claims.name ? claims.name : null,
    picture: typeof claims.picture === 'string' && claims.picture ? claims.picture : null,
    emailVerified: claims.email_verified === true,
    mfaVerified: typeof firebase?.sign_in_second_factor === 'string' && firebase.sign_in_second_factor.length > 0,
  }
}
