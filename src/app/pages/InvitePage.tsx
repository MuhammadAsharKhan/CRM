import { AlertCircle, ArrowRight, Loader2, MailCheck, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router'

import type { Role } from '../../shared/types'
import { ApiError, api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useToast } from '../components/ui'

interface InvitationPreview {
  workspaceName: string
  role: Role
  email: string
  inviterName: string
  expiresAt: number
}

/** Accepts once per token even if StrictMode mounts the effect twice. */
const accepting = new Set<string>()

const ROLE_COPY: Record<Role, string> = {
  owner: 'an owner',
  admin: 'an admin',
  member: 'a member',
  viewer: 'a viewer',
}

export function InvitePage() {
  const { token = '' } = useParams()
  const { user, ready } = useAuth()
  const navigate = useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState<{ message: string; code?: string } | null>(null)

  const preview = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<InvitationPreview>(`/invitations/${encodeURIComponent(token)}`),
    retry: false,
    enabled: Boolean(token) && !user,
  })

  // Signed in: accept straight away, then land inside the invited workspace.
  useEffect(() => {
    if (!ready || !user || !token || joined || accepting.has(token)) return
    accepting.add(token)
    setError(null)
    api<{ workspace: { name: string } }>(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST' })
      .then(async (result) => {
        setJoined(true)
        // The new membership changes /me, so every cached workspace read is stale.
        await queryClient.invalidateQueries()
        toast(`You joined ${result.workspace.name}`)
        navigate('/overview', { replace: true })
      })
      .catch((caught: unknown) => {
        accepting.delete(token)
        setError({
          message: caught instanceof Error ? caught.message : 'That invitation could not be accepted.',
          code: caught instanceof ApiError ? caught.code : undefined,
        })
      })
  }, [ready, user, token, joined, navigate, queryClient, toast])

  // The token travels in `next`, so signing in comes back to this page, which
  // accepts it as soon as a user is present.
  const signIn = () => navigate(`/auth?next=${encodeURIComponent(`/invite/${token}`)}`)

  const card = (children: React.ReactNode) => (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full max-w-[480px] flex-col justify-center px-5 py-10">
        <Link to="/" className="mb-8 inline-flex w-fit items-center gap-2.5" aria-label="Trellis home">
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
        <div className="rounded-card border border-line bg-surface p-6 shadow-card sm:p-7">{children}</div>
      </div>
    </div>
  )

  if (!ready) {
    return card(
      <div className="flex items-center justify-center py-6" role="status" aria-label="Loading invitation">
        <Loader2 className="size-5 animate-spin text-faint" aria-hidden />
      </div>,
    )
  }

  if (error || (preview.error && !user)) {
    const failure = error ?? {
      message: preview.error instanceof Error ? preview.error.message : 'That invitation is not available.',
      code: preview.error instanceof ApiError ? preview.error.code : undefined,
    }
    const stale = failure.code === 'invitation_used' || failure.code === 'invitation_expired'
    return card(
      <div className="text-center">
        <span className="mx-auto grid size-11 place-items-center rounded-card bg-warning/10 text-warning">
          <AlertCircle className="size-5" aria-hidden />
        </span>
        <h1 className="mt-4 text-[19px] font-semibold tracking-tight">
          {stale ? 'This invitation is no longer usable' : 'We could not accept that invitation'}
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-muted">{failure.message}</p>
        <Link
          to="/"
          className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-control bg-fg px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-[#26262c]"
        >
          Go to Trellis
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>,
    )
  }

  if (user) {
    return card(
      <div className="text-center">
        <span className="mx-auto grid size-11 place-items-center rounded-card bg-accent-soft text-accent">
          {joined ? <MailCheck className="size-5" aria-hidden /> : <Loader2 className="size-5 animate-spin" aria-hidden />}
        </span>
        <h1 className="mt-4 text-[19px] font-semibold tracking-tight">
          {joined ? 'You are in' : 'Joining the workspace…'}
        </h1>
        <p className="mt-2 text-[13.5px] text-muted">
          {joined ? 'Taking you to the dashboard.' : `Accepting the invitation for ${user.email ?? 'your account'}.`}
        </p>
      </div>,
    )
  }

  if (preview.isLoading) {
    return card(
      <div className="flex items-center justify-center py-6" role="status" aria-label="Loading invitation">
        <Loader2 className="size-5 animate-spin text-faint" aria-hidden />
      </div>,
    )
  }

  if (!preview.data) {
    return card(
      <div className="text-center">
        <h1 className="text-[19px] font-semibold tracking-tight">That invitation does not exist</h1>
        <p className="mt-2 text-[13.5px] text-muted">Ask the person who invited you for a new link.</p>
      </div>,
    )
  }

  return card(
    <div>
      <span className="grid size-11 place-items-center rounded-card bg-accent-soft text-accent">
        <Users className="size-5" aria-hidden />
      </span>
      <h1 className="mt-4 text-[20px] font-semibold leading-snug tracking-tight">
        {preview.data.inviterName} invited you to {preview.data.workspaceName}
      </h1>
      <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
        You will join as {ROLE_COPY[preview.data.role]}. The invitation was sent to{' '}
        <span className="font-medium text-fg">{preview.data.email}</span>, so sign in with that address.
      </p>
      <button
        type="button"
        onClick={signIn}
        className="mt-5 inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-control bg-fg px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-[#26262c]"
      >
        Sign in to join
        <ArrowRight className="size-4" aria-hidden />
      </button>
      <p className="mt-3 text-center text-[12px] text-muted">
        No account yet? Creating one with {preview.data.email} works too.
      </p>
    </div>,
  )
}
