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
}
