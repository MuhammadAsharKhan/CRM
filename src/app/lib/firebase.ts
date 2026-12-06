import { initializeApp, type FirebaseApp } from 'firebase/app'
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth'

/**
 * Firebase Authentication for the browser.
 *
 * The config comes from Vite env vars (see `.env.example`). Nothing here is a
 * secret: these values identify the Firebase project and are shipped to every
 * visitor by design. The Worker verifies the ID token against the same project.
 */
const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
}

/** False when the build has no Firebase config; the UI explains what is missing. */
export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId)

let app: FirebaseApp | null = null
let instance: Auth | null = null

/**
 * The single Auth instance, created on first use. Returns null when the build
 * has no config, so importing this module never throws at startup.
 */
export function firebaseAuth(): Auth | null {
  if (!firebaseConfigured) return null
  if (!instance) {
    app = initializeApp(config)
    const auth = getAuth(app)
    // Local development against `firebase emulators:start --only auth`.
    const emulator = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST
    if (emulator) connectAuthEmulator(auth, `http://${emulator}`, { disableWarnings: true })
    instance = auth
  }
  return instance
}

export {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
}
export type { User }
