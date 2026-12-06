import type { Auth, User } from 'firebase/auth'

/**
 * Firebase Authentication for the browser.
 *
 * The SDK is imported on demand, not at module load: a marketing visitor never
 * touches it, so the entry bundle stays small and the landing page paints first.
 * The config comes from Vite env vars (see `.env.example`); nothing here is a
 * secret — these values identify the Firebase project and ship to every visitor
 * by design. The Worker verifies the ID token against the same project.
 */
const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
}

/** False when the build has no Firebase config; the UI explains what is missing. */
export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId)

let instance: Promise<Auth | null> | null = null

/** The single Auth instance, created on first use (and only once). */
export function firebaseAuth(): Promise<Auth | null> {
  instance ??= create()
  return instance
}

async function create(): Promise<Auth | null> {
  if (!firebaseConfigured) return null
  const [appSdk, authSdk] = await Promise.all([import('firebase/app'), import('firebase/auth')])
  const app = appSdk.initializeApp(config)
  const auth = authSdk.getAuth(app)
  // Local development against `firebase emulators:start --only auth`.
  const emulator = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST
  if (emulator) authSdk.connectAuthEmulator(auth, `http://${emulator}`, { disableWarnings: true })
  return auth
}

/** The user as Firebase reports it now; null when signed out. */
export async function currentUser(): Promise<User | null> {
  const auth = await firebaseAuth()
  return auth?.currentUser ?? null
}

/** The current ID token, optionally force-refreshed. Null when signed out. */
export async function currentIdToken(forceRefresh = false): Promise<string | null> {
  const user = await currentUser()
  if (!user) return null
  try {
    return await user.getIdToken(forceRefresh)
  } catch {
    return null
  }
}

/** Subscribes to sign-in, sign-out and token refreshes; returns the unsubscribe. */
export async function watchAuth(onChange: (user: User | null) => void): Promise<() => void> {
  const auth = await firebaseAuth()
  if (!auth) return () => {}
  const { onIdTokenChanged } = await import('firebase/auth')
  return onIdTokenChanged(auth, onChange)
}

export async function signInWithGoogle(): Promise<void> {
  const auth = await firebaseAuth()
  if (!auth) throw new Error('Firebase is not configured for this build.')
  const { GoogleAuthProvider, signInWithPopup } = await import('firebase/auth')
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  await signInWithPopup(auth, provider)
}

export async function signInWithEmailPassword(email: string, password: string): Promise<void> {
  const auth = await firebaseAuth()
  if (!auth) throw new Error('Firebase is not configured for this build.')
  const { signInWithEmailAndPassword } = await import('firebase/auth')
  await signInWithEmailAndPassword(auth, email, password)
}

export async function signUpWithEmailPassword(email: string, password: string): Promise<void> {
  const auth = await firebaseAuth()
  if (!auth) throw new Error('Firebase is not configured for this build.')
  const { createUserWithEmailAndPassword } = await import('firebase/auth')
  await createUserWithEmailAndPassword(auth, email, password)
}

export async function signOutFromFirebase(): Promise<void> {
  const auth = await firebaseAuth()
  if (!auth) return
  const { signOut } = await import('firebase/auth')
  await signOut(auth)
}
