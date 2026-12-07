// Client for the platform control plane. Every call goes through `api()`, so it
// carries the Firebase token and the same retry rules as the tenant API. A 404
// here is the normal answer for everybody who is not an operator.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from './api'

export interface PlatformOverview {
  totals: { workspaces: number; users: number; membersActive: number; storageBytes: number; aiCallsToday: number; requestsToday: number; writesToday: number }
  limits: {
    records: number
    members: number
    storageBytes: number
    aiCallsPerDay: number
    emailsPerDay: number
    importRows: number
    webhooks: number
    platform: { requestsPerDay: number; writesPerDay: number; neuronsPerDay: number }
    neuronsPerAiCall: number
    r2: { storageBytes: number; classAPerMonth: number; classBPerMonth: number; writesThisMonth: number; readsThisMonth: number; storedBytes: number }
  }
  degraded: boolean
  resetsAt: string
}

export interface PlatformWorkspace {
  id: string
  name: string
  ownerEmail: string | null
  memberCount: number
  recordCounts: { contacts: number; companies: number; deals: number; tasks: number }
  storageBytes: number
  status: string
  createdAt: number
  lastActivityAt: number | null
}

export interface PlatformWorkspaceDetail extends PlatformWorkspace {
  aiCallsToday: number
  requestsToday: number
  writesToday: number
  emailsSentToday: number
}

export type PlatformPage<T> = { items: T[]; total: number; page: number; pageSize: number; hasMore: boolean }

export interface PlatformUsage {
  day: string
  resetsAt: string
  degraded: boolean
  metrics: { label: string; used: number; limit: number; unit: 'count' | 'bytes'; percent: number }[]
  history: { period: string; requests: number; writes: number; aiCalls: number }[]
  killSwitch: { enabled: boolean; reason: string | null; since: number | null; updatedBy: string | null }
}

export interface PlatformAudit {
  id: string
  actorName: string | null
  action: string
  targetType: string | null
  targetId: string | null
  metadata: Record<string, unknown>
  createdAt: number
}

export interface PlatformHealth {
  ok: boolean
  status: string
  appVersion: string
  schemaVersion: number
  appliedSchemaVersion: number | null
  checks: Record<string, { status: string }>
  bindings: Record<string, string>
  killSwitch: PlatformUsage['killSwitch']
  superadminEmails: number
}

export const usePlatformOverview = (enabled = true) =>
  useQuery({ queryKey: ['platform', 'overview'], queryFn: () => api<PlatformOverview>('/platform/overview'), enabled, retry: false })

export const usePlatformWorkspaces = (query: { q: string; page: number }) =>
  useQuery({
    queryKey: ['platform', 'workspaces', query.q, query.page],
    queryFn: () => api<PlatformPage<PlatformWorkspace>>(`/platform/workspaces?page=${query.page}&q=${encodeURIComponent(query.q)}`),
    placeholderData: (previous) => previous,
  })

export const usePlatformWorkspace = (id: string | null) =>
  useQuery({
    queryKey: ['platform', 'workspace', id],
    queryFn: () => api<PlatformWorkspaceDetail>(`/platform/workspaces/${id}`),
    enabled: Boolean(id),
  })

export const usePlatformUsage = () => useQuery({ queryKey: ['platform', 'usage'], queryFn: () => api<PlatformUsage>('/platform/usage') })

export const usePlatformAudit = (action: string, page: number) =>
  useQuery({
    queryKey: ['platform', 'audit', action, page],
    queryFn: () => api<PlatformPage<PlatformAudit>>(`/platform/audit?page=${page}&action=${encodeURIComponent(action)}`),
    placeholderData: (previous) => previous,
  })

export const usePlatformHealth = () => useQuery({ queryKey: ['platform', 'health'], queryFn: () => api<PlatformHealth>('/platform/health') })

function usePlatformMutation<TInput, TOutput = void>(run: (input: TInput) => Promise<TOutput>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await Promise.all(
        [['platform', 'overview'], ['platform', 'workspaces'], ['platform', 'usage'], ['platform', 'audit'], ['platform', 'health']].map((key) =>
          client.invalidateQueries({ queryKey: key }),
        ),
      )
    },
  })
}

export const useSuspendWorkspace = () =>
  usePlatformMutation((input: { id: string; reason: string }) => api(`/platform/workspaces/${input.id}/suspend`, { method: 'POST', json: { reason: input.reason } }))

export const useUnsuspendWorkspace = () => usePlatformMutation((input: { id: string }) => api(`/platform/workspaces/${input.id}/unsuspend`, { method: 'POST', json: {} }))

export const useResetDemo = () =>
  usePlatformMutation(() => api<{ ok: boolean; reset: boolean }>('/platform/demo/reset', { method: 'POST', json: {} }))

export const useKillSwitch = () =>
  usePlatformMutation((input: { enabled: boolean; reason: string }) => api('/platform/kill-switch', { method: 'POST', json: input }))
