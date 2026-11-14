import type { Env } from './env'

/**
 * Everything the rest of the Worker needs to know about the person making a
 * request. Nothing else from the provider (tokens, claims, sessions) escapes
 * this module, so swapping the provider cannot change the data model.
 */
export interface Identity {
  /** Provider subject: the stable key for a person, stored as `users.id`. */
  userId: string
  email: string | null
  name: string | null
  picture: string | null
}

export interface IdentityProvider {
  /** For logs and `/api/health`; never used to branch on behaviour. */
  readonly kind: string
  /** Returns the signed-in person, or `null` when the request carries none. */
  resolve(request: Request, env: Env): Promise<Identity | null>
}

/** The single seat this deployment has today, seeded as a real `users` row. */
export const LOOPBACK_IDENTITY: Identity = {
  userId: 'local-user',
  email: 'alex@yourcompany.com',
  name: 'Alex Morgan',
  picture: null,
}

/**
 * v1 adapter: there is no sign-in yet, so every request is the same person.
 * The OIDC adapter returns this exact shape from a verified token, which is why
 * no route or query changes when it replaces this one.
 */
export const loopbackIdentity: IdentityProvider = {
  kind: 'loopback',
  async resolve() {
    return LOOPBACK_IDENTITY
  },
}

/** Chooses the adapter for this deployment. One place, no branching elsewhere. */
export function identityProviderFor(_env: Env): IdentityProvider {
  return loopbackIdentity
}
