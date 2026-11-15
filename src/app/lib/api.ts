import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { Activity, Company, Contact, Deal, Me, Overview, Role, StoredFile, Task } from '../../shared/types'
import type { Page } from '../../shared/pagination'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public fields?: Record<string, string>,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...rest,
    headers: {
      accept: 'application/json',
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(rest.headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  if (!response.ok) {
    let message = response.statusText
    let code: string | undefined
    let fields: Record<string, string> | undefined
    try {
      const body = (await response.json()) as { error?: string; message?: string; fields?: Record<string, string> }
      message = body.message ?? body.error ?? message
      code = body.error
      fields = body.fields
    } catch {
      /* no body */
    }
    throw new ApiError(response.status, message, code, fields)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  return search.toString()
}

// Queries

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: false, staleTime: 60_000 })
export const useOverview = () => useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/overview') })

export interface ContactsQuery {
  q?: string
  status?: string
  companyId?: string
  sort?: 'activity' | 'name'
  page?: number
  pageSize?: number
}
export const useContacts = (query: ContactsQuery) =>
  useQuery({
    queryKey: ['contacts', query],
    queryFn: () => api<Page<Contact>>(`/contacts?${qs({ ...query })}`),
    placeholderData: (previous) => previous,
  })

export type ContactDetailData = {
  contact: Contact
  activities: Activity[]
  activityTotal: number
  deals: Deal[]
  files: StoredFile[]
}
export const useContact = (id: string | undefined) =>
  useQuery({
    queryKey: ['contact', id],
    queryFn: () => api<ContactDetailData>(`/contacts/${id}`),
    enabled: Boolean(id),
  })

export interface CompaniesQuery {
  q?: string
  sort?: 'name' | 'recent'
  page?: number
  pageSize?: number
}
export const useCompanies = (query: CompaniesQuery = {}) =>
  useQuery({
    queryKey: ['companies', query],
    queryFn: () => api<Page<Company>>(`/companies?${qs({ ...query })}`),
    placeholderData: (previous) => previous,
  })

export type CompanyDetailData = {
  company: Company
  contacts: Contact[]
  deals: Deal[]
  activities: Activity[]
  activityTotal: number
}
export const useCompany = (id: string | undefined) =>
  useQuery({
    queryKey: ['company', id],
    queryFn: () => api<CompanyDetailData>(`/companies/${id}`),
    enabled: Boolean(id),
  })

export type DealBoard = { items: Deal[]; hasMore: Record<string, boolean>; perStage: number }
export const useDealsBoard = (perStage = 60, enabled = true) =>
  useQuery({
    queryKey: ['deals-board', perStage],
    queryFn: () => api<DealBoard>(`/deals?perStage=${perStage}`),
    enabled,
  })

export const useDealsList = (page: number, pageSize = 50) =>
  useQuery({
    queryKey: ['deals-list', page, pageSize],
    queryFn: () => api<Page<Deal>>(`/deals?view=list&page=${page}&pageSize=${pageSize}`),
    placeholderData: (previous) => previous,
  })

export type StageSlice = { items: Deal[]; nextCursor: string | null }
export const fetchStageSlice = (stage: string, cursor: string, limit = 50) =>
  api<StageSlice>(`/deals?stage=${stage}&limit=${limit}&cursor=${encodeURIComponent(cursor)}`)

export type DealDetailData = { deal: Deal; activities: Activity[]; activityTotal: number; files: StoredFile[] }
export const useDeal = (id: string | null) =>
  useQuery({
    queryKey: ['deal', id],
    queryFn: () => api<DealDetailData>(`/deals/${id}`),
    enabled: Boolean(id),
  })

export interface TasksQuery {
  status?: 'open' | 'done' | 'all'
  q?: string
  page?: number
  pageSize?: number
  contactId?: string
  dealId?: string
}
export const useTasks = (query: TasksQuery = {}) =>
  useQuery({
    queryKey: ['tasks', query],
    queryFn: () => api<Page<Task>>(`/tasks?${qs({ ...query })}`),
    placeholderData: (previous) => previous,
  })

export const useActivities = (query: { contactId?: string; dealId?: string; companyId?: string; page?: number; pageSize?: number }) =>
  useQuery({
    queryKey: ['activities', query],
    queryFn: () => api<Page<Activity>>(`/activities?${qs({ ...query })}`),
    enabled: Boolean(query.contactId || query.dealId || query.companyId),
    placeholderData: (previous) => previous,
  })

export const useSearch = (q: string) =>
  useQuery({
    queryKey: ['search', q],
    queryFn: () =>
      api<{
        contacts: { id: string; name: string; email: string | null; hue: number }[]
        companies: { id: string; name: string; domain: string | null; hue: number }[]
        deals: { id: string; title: string; stage: string; value: number }[]
      }>(`/search?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length > 0,
    staleTime: 10_000,
  })

export type SearchType = 'contacts' | 'companies' | 'deals'
export type SearchHit = { id: string; name?: string; email?: string | null; companyName?: string | null; domain?: string | null; industry?: string | null; title?: string; stage?: string; value?: number; hue?: number }
export const useSearchAll = (type: SearchType, q: string, page = 0) =>
  useQuery({
    queryKey: ['search-all', type, q, page],
    queryFn: () => api<Page<SearchHit>>(`/search?type=${type}&q=${encodeURIComponent(q)}&page=${page}&pageSize=50`),
    enabled: q.trim().length > 0,
  })

// Mutations. Each invalidates the lists it can affect; detail pages refetch
// through their own keys.

export function useInvalidate() {
  const client = useQueryClient()
  return (...keys: string[]) => Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] })))
}

export function useApiMutation<TInput, TResult>(
  run: (input: TInput) => Promise<TResult>,
  invalidates: string[],
  options?: {
    onSuccess?: (result: TResult, input: TInput) => void
    onError?: (error: unknown, input: TInput) => void
  },
) {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: run,
    onSuccess: async (result, input) => {
      await invalidate(...invalidates)
      options?.onSuccess?.(result, input)
    },
    onError: (error, input) => options?.onError?.(error, input),
  })
}

export async function uploadFile(
  file: File,
  target: { contactId?: string; dealId?: string; companyId?: string },
): Promise<StoredFile> {
  const form = new FormData()
  form.set('file', file)
  if (target.contactId) form.set('contactId', target.contactId)
  if (target.dealId) form.set('dealId', target.dealId)
  if (target.companyId) form.set('companyId', target.companyId)
  const result = await api<{ file: StoredFile }>('/files', { method: 'POST', body: form })
  return result.file
}

export async function uploadAvatar(contactId: string, file: File): Promise<string> {
  const form = new FormData()
  form.set('file', file)
  const result = await api<{ avatarKey: string }>(`/files/avatar/${contactId}`, { method: 'PUT', body: form })
  return result.avatarKey
}

// Members and assignment (Prompt 2, Step 5)

export type Member = { id: string; name: string; role: Role; isYou: boolean; email?: string | null }

/** Everyone active in this workspace; assignee pickers and attribution use it. */
export const useMembers = () =>
  useQuery({ queryKey: ['members'], queryFn: () => api<{ items: Member[] }>('/members'), staleTime: 60_000 })

const ASSIGN_INVALIDATES = ['contact', 'company', 'deal', 'deals-board', 'deals-list', 'contacts', 'companies', 'tasks', 'overview']

export const useSetAssignee = () =>
  useApiMutation(
    (input: { path: 'contacts' | 'companies' | 'deals' | 'tasks'; id: string; assigneeId: string | null }) =>
      api(`/${input.path}/${input.id}`, { method: 'PATCH', json: { assigneeId: input.assigneeId } }),
    ASSIGN_INVALIDATES,
  )

export const useBulkAssign = (table: 'contacts' | 'deals') =>
  useApiMutation(
    (input: { ids: string[]; assigneeId: string | null }) => api(`/${table}/assign`, { method: 'POST', json: input }),
    ASSIGN_INVALIDATES,
  )
