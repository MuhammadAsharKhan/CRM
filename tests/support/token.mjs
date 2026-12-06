// Firebase Auth emulator ID tokens: unsigned JWTs (`alg: none`) with the same
// claims a real token carries. The Worker verifies them through
// firebase-auth-cloudflare-workers in emulator mode, so the signature path is
// skipped but aud / iss / exp / auth_time are still enforced — the same code
// path production uses, minus the network fetch of Google's public keys.

export const TEST_PROJECT_ID = 'crm-test-project'
export const TEST_EMULATOR_HOST = '127.0.0.1:9099'

/** The account every pre-existing suite acts as (the seeded workspace owner). */
export const DEFAULT_USER = {
  uid: 'local-user',
  email: 'alex@yourcompany.com',
  name: 'Alex Morgan',
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

/**
 * Builds an emulator ID token. `expiresIn` is seconds from now (negative makes
 * an already-expired token, for tests that need a rejection).
 */
export function makeIdToken(user = DEFAULT_USER, options = {}) {
  const issuedAt = Math.floor(Date.now() / 1000)
  const projectId = options.projectId ?? TEST_PROJECT_ID
  const payload = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: user.uid,
    user_id: user.uid,
    iat: issuedAt,
    auth_time: issuedAt,
    exp: issuedAt + (options.expiresIn ?? 3600),
    firebase: { sign_in_provider: user.provider ?? 'google.com', identities: {} },
    ...(user.email ? { email: user.email, email_verified: true } : {}),
    ...(user.name ? { name: user.name } : {}),
    ...(user.picture ? { picture: user.picture } : {}),
  }
  return `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(payload)}.`
}

/** `Authorization` value for a test account. */
export function authHeader(user = DEFAULT_USER) {
  return { authorization: `Bearer ${makeIdToken(user)}` }
}
