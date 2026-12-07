// Client hooks for the showcase features: charts, saved segments, trash and the
// first-run tour. They share the same `api()` transport (token, retries, demo
// prefix) as the rest of the app.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from './api'

const qs = (params: Record<string, string | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value)
  const text = search.toString()
  return text ? `?${text}` : ''
}

// Charts ---------------------------------------------------------------------

export type HeatmapData = { days: { date: string; count: number }[]; total: number; max: number; windowDays: number }
export const useActivityHeatmap = (scope: { contactId?: string; dealId?: string; companyId?: string } = {}) =>
  useQuery({
    queryKey: ['heatmap', scope.contactId ?? '', scope.dealId ?? '', scope.companyId ?? ''],
    queryFn: () => api<HeatmapData>(`/analytics/activity${qs({ ...scope, days: '371' })}`),
    staleTime: 60_000,
  })

export type CohortData = { weeks: number; items: { cohort: string; size: number; weeks: { week: number; active: number; percent: number }[] }[] }
export const useCohorts = () =>
  useQuery({ queryKey: ['cohorts'], queryFn: () => api<CohortData>('/analytics/cohorts'), staleTime: 60_000 })

export type FunnelData = { pipelineId: string; items: { key: string; label: string; count: number; value: number }[]; total: number; totalValue: number }
export const useFunnel = (pipelineId?: string) =>
  useQuery({
    queryKey: ['funnel', pipelineId ?? 'default'],
    queryFn: () => api<FunnelData>(`/analytics/funnel${qs({ pipelineId })}`),
    staleTime: 30_000,
  })

// Saved segments -------------------------------------------------------------

export type SegmentEntityName = 'contacts' | 'companies' | 'deals' | 'tasks'
export type Segment = {
  id: string
  name: string
  entity: SegmentEntityName
  filters: Record<string, string>
  isShared: boolean
  mine: boolean
  createdAt: number
  updatedAt: number
}

export const useSegments = (entity: SegmentEntityName) =>
  useQuery({
    queryKey: ['segments', entity],
    queryFn: () => api<{ items: Segment[] }>(`/segments?entity=${entity}`),
    staleTime: 30_000,
  })

export const useCreateSegment = (entity: SegmentEntityName) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; filters: Record<string, string>; isShared: boolean }) =>
      api<{ segment: Segment }>('/segments', { method: 'POST', json: { ...input, entity } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['segments', entity] }),
  })
}

export const useDeleteSegment = (entity: SegmentEntityName) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api(`/segments/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['segments', entity] }),
  })
}

// Trash ----------------------------------------------------------------------

export type TrashEntry = { id: string; label: string; deletedAt: number; purgesAt: number }
export type TrashData = { retentionDays: number; items: Record<'contacts' | 'companies' | 'deals' | 'tasks' | 'activities' | 'files', TrashEntry[]> }

export const useTrash = () => useQuery({ queryKey: ['trash'], queryFn: () => api<TrashData>('/trash'), staleTime: 15_000 })

export const useRestoreTrash = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { entity: string; id: string }) => api(`/trash/${input.entity}/${input.id}/restore`, { method: 'POST' }),
    onSuccess: async () => {
      await Promise.all(['trash', 'contacts', 'companies', 'deals', 'tasks', 'activities', 'overview'].map((key) => client.invalidateQueries({ queryKey: [key] })))
    },
  })
}

export const usePurgeTrash = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { entity: string; id: string }) => api(`/trash/${input.entity}/${input.id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['trash'] }),
  })
}

// First-run tour -------------------------------------------------------------

export const useTour = (tour: string, enabled = true) =>
  useQuery({
    queryKey: ['tour', tour],
    queryFn: () => api<{ tour: string; dismissed: boolean; dismissedAt: number | null }>(`/tours/${tour}`),
    enabled,
    staleTime: Infinity,
  })

export const useDismissTour = (tour: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api(`/tours/${tour}/dismiss`, { method: 'POST' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['tour', tour] }),
  })
}
