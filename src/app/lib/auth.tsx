import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

import type { User } from 'firebase/auth'

import { firebaseAuth, firebaseConfigured, onIdTokenChanged, signOut } from './firebase'

interface AuthState {
  user: User | null
  /** False until Firebase has reported the restored session (or that there is none). */
  ready: boolean
  /** False when the build has no VITE_FIREBASE_* config. */
  configured: boolean
}

const AuthContext = createContext<AuthState | null>(null)

/**
 * Tracks the signed-in person. `onIdTokenChanged` fires on sign-in, sign-out and
 * whenever the ID token is refreshed, so the token used by the API client is
 * always the current one.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    ready: !firebaseConfigured,
    configured: firebaseConfigured,
  })

  useEffect(() => {
    const auth = firebaseAuth()
    if (!auth) {
      setState({ user: null, ready: true, configured: false })
      return
    }
    return onIdTokenChanged(auth, (user) => setState({ user, ready: true, configured: true }))
  }, [])

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}

/** Signs out of Firebase. The API client and query cache are reset by the caller. */
export async function signOutOfApp(): Promise<void> {
  const auth = firebaseAuth()
  if (auth) await signOut(auth)
}
