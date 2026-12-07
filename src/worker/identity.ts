/**
 * The person making a request, in the only shape the rest of the Worker sees.
 *
 * Everything here comes from a verified Firebase ID token; no route reads a
 * user id, email or role from the client. Swapping identity providers means
 * changing `firebase.ts`, not this contract.
 */
export interface Identity {
  /** Firebase `uid`: the stable key for a person, stored as `users.id`. */
  userId: string
  email: string | null
  name: string | null
  picture: string | null
  /**
   * `email_verified` from the ID token. The platform surface requires it; a
   * tenant route ignores it, because a workspace invite is its own proof.
   */
  emailVerified?: boolean
  /** True when the token was minted after a second factor (MFA) challenge. */
  mfaVerified?: boolean
}
