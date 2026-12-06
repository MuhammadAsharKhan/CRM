import { AlertCircle, ArrowLeft, ArrowRight, Loader2, Mail } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'

import { useAuth } from '../lib/auth'
import {
  firebaseConfigured,
  signInWithEmailPassword,
  signInWithGoogle,
  signUpWithEmailPassword,
} from '../lib/firebase'

type Mode = 'signin' | 'signup'

/** Firebase auth codes → something a person can act on. */
function authErrorMessage(error: unknown): string {
  const code = (error as { code?: string } | null)?.code ?? ''
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'That email and password do not match. Check them, or create an account.'
    case 'auth/invalid-email':
      return 'That email address does not look right.'
    case 'auth/email-already-in-use':
      return 'That email already has an account. Sign in instead.'
    case 'auth/weak-password':
      return 'Choose a password with at least 6 characters.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a minute and try again.'
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google popup. Allow popups for this site and try again.'
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'The Google window was closed before finishing. Try again.'
    case 'auth/account-exists-with-different-credential':
      return 'That email is registered with a password. Sign in with email instead.'
    case 'auth/unauthorized-domain':
      return 'This domain is not authorised in Firebase. Add it under Authentication → Settings.'
    case 'auth/operation-not-allowed':
      return 'That sign-in method is turned off in Firebase. Enable it under Authentication → Sign-in method.'
    case 'auth/network-request-failed':
      return 'The network request failed. Check your connection and try again.'
    case 'auth/api-key-not-valid.-please-pass-a-valid-api-key.':
    case 'auth/api-key-not-valid':
    case 'auth/invalid-api-key':
    case 'auth/configuration-not-found':
    case 'auth/invalid-app-credential':
      return 'Sign-in is not available right now. The site administrator needs to finish the Firebase setup for this deployment.'
    case 'auth/internal-error':
      return 'Sign-in hit an unexpected error. Try again in a moment.'
    default:
      // The SDK's own text reads like a stack trace and names project internals,
      // so it is logged for the console, never shown on the page.
      console.warn('[auth] unhandled sign-in error', error)
      return 'Sign-in failed. Check your connection and try again.'
  }
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden focusable="false">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.9-.1-1.5-.2-2.2H12v4.1h6.5c-.1 1.1-.8 2.7-2.4 3.8l-.02.14 3.5 2.7.24.02c2.2-2 3.5-5 3.5-8.5"
      />
      <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.8-2.9l-3.7-2.9c-1 .7-2.3 1.2-4.1 1.2-3.1 0-5.8-2-6.7-4.9l-.13.01-3.6 2.8-.05.13C3.4 21.3 7.4 24 12 24" />
      <path fill="#FBBC05" d="M5.3 14.5a7 7 0 0 1-.4-2.5c0-.9.2-1.7.4-2.5l-.01-.17-3.7-2.8-.12.06A12 12 0 0 0 0 12c0 1.9.5 3.8 1.4 5.4z" />
      <path fill="#EA4335" d="M12 4.7c2.2 0 3.7.9 4.6 1.7l3.3-3.2C17.9 1.2 15.2 0 12 0 7.4 0 3.4 2.7 1.4 6.6l3.9 3a7 7 0 0 1 6.7-4.9" />
    </svg>
  )
}

export function AuthPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { user, ready } = useAuth()
  const next = params.get('next') || '/'
  const [mode, setMode] = useState<Mode>(params.get('mode') === 'signup' ? 'signup' : 'signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'google' | 'email' | null>(null)

  if (ready && user) return <Navigate to={next} replace />


  const run = async (kind: 'google' | 'email', action: () => Promise<unknown>) => {
    setError(null)
    setBusy(kind)
    try {
      await action()
      navigate(next, { replace: true })
    } catch (caught) {
      setError(authErrorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  const onGoogle = () => {
    if (!firebaseConfigured) return
    void run('google', () => signInWithGoogle())
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!firebaseConfigured) return
    const trimmed = email.trim()
    void run('email', () =>
      mode === 'signup' ? signUpWithEmailPassword(trimmed, password) : signInWithEmailPassword(trimmed, password),
    )
  }

  const signup = mode === 'signup'

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full max-w-6xl flex-col px-5 py-6 sm:px-6">
        <Link to="/" className="inline-flex w-fit items-center gap-2.5" aria-label="Trellis home">
          <span className="grid size-8 place-items-center rounded-[10px] bg-fg text-white">
            <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
              <circle cx="9" cy="9" r="3.2" />
              <path d="M3.5 19c.8-3.6 3.2-5.5 5.5-5.5s4.7 1.9 5.5 5.5z" />
              <circle cx="17" cy="8" r="2.2" />
              <path d="M14 14.5c.5-2 1.8-3 3-3s2.5 1 3 3z" />
            </svg>
          </span>
          <span className="text-[15px] font-semibold tracking-tight">Trellis</span>
        </Link>

        <div className="flex flex-1 items-center justify-center py-8">
          <div className="w-full max-w-[400px]">
            <h1 className="text-[26px] font-semibold tracking-[-0.02em]">
              {signup ? 'Create your workspace' : 'Welcome back'}
            </h1>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
              {signup
                ? 'Free, no card. You get a workspace with sample data you can clear at any time.'
                : 'Sign in to the workspace your team shares.'}
            </p>

            {!firebaseConfigured && (
              <div className="mt-5 flex gap-2.5 rounded-control border border-warning/30 bg-warning-soft p-3 text-[12.5px] leading-relaxed text-warning">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>
                  Firebase is not configured in this build. Set <code className="font-mono">VITE_FIREBASE_API_KEY</code>,{' '}
                  <code className="font-mono">VITE_FIREBASE_AUTH_DOMAIN</code>,{' '}
                  <code className="font-mono">VITE_FIREBASE_PROJECT_ID</code> and{' '}
                  <code className="font-mono">VITE_FIREBASE_APP_ID</code> (see{' '}
                  <code className="font-mono">.env.example</code>), then restart the dev server.
                </p>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-5 flex gap-2.5 rounded-control border border-danger/25 bg-danger-soft p-3 text-[12.5px] leading-relaxed text-danger"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>{error}</p>
              </div>
            )}

            <button
              type="button"
              onClick={onGoogle}
              disabled={!firebaseConfigured || busy !== null}
              className="mt-5 inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-control border border-line-strong bg-surface text-[14px] font-medium shadow-card transition-colors hover:bg-surface-2 disabled:opacity-60"
            >
              {busy === 'google' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <GoogleMark />}
              {signup ? 'Sign up with Google' : 'Continue with Google'}
            </button>

            <div className="my-5 flex items-center gap-3" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              <span className="text-[11.5px] uppercase tracking-[0.1em] text-faint">or use email</span>
              <span className="h-px flex-1 bg-line" />
            </div>

            <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="auth-email" className="text-[13px] font-medium">
                  Work email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  name="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@company.com"
                  className="h-10 w-full rounded-control border border-line-strong bg-surface px-3 text-[13.5px] placeholder:text-faint focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="auth-password" className="text-[13px] font-medium">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  name="password"
                  autoComplete={signup ? 'new-password' : 'current-password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={signup ? 'At least 6 characters' : 'Your password'}
                  className="h-10 w-full rounded-control border border-line-strong bg-surface px-3 text-[13.5px] placeholder:text-faint focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15"
                />
              </div>
              <button
                type="submit"
                disabled={!firebaseConfigured || busy !== null}
                className="mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-control bg-fg text-[14px] font-medium text-white transition-colors hover:bg-[#26262c] disabled:opacity-60"
              >
                {busy === 'email' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                {signup ? 'Create account' : 'Sign in'}
              </button>
            </form>

            <p className="mt-5 text-center text-[13px] text-muted">
              {signup ? 'Already have an account?' : 'New to Trellis?'}{' '}
              <button
                type="button"
                onClick={() => {
                  setMode(signup ? 'signin' : 'signup')
                  setError(null)
                }}
                className="font-medium text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg"
              >
                {signup ? 'Sign in' : 'Create a free account'}
              </button>
            </p>

            <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
              <Link to="/" className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-fg">
                <ArrowLeft className="size-3.5" aria-hidden />
                Back to home
              </Link>
              <Link to="/demo" className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-fg">
                Browse the demo
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
