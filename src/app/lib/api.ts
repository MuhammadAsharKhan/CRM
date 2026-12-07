import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type {
  Activity,
  AiDraft,
  AuditEvent,
  Checklist,
  Company,
  Contact,
  CustomField,
  CustomFieldEntity,
  Deal,
  EmailTemplate,
  Forecast,
  ForecastPeriod,
  Goal,
  LeadForm,
  LeadFormSubmission,
  Me,
  Notification,
  Overview,
  Pipeline,
  Role,
  Sequence,
  SequenceEnrollment,
  ShareLink,
  StoredFile,
  Task,
  Usage,
  Webhook,
} from '../../shared/types'
import type { Page } from '../../shared/pagination'
import { currentIdToken, signOutFromFirebase } from './firebase'
import { ApiError, parseResponse, request, type RequestInitWithJson } from './request'

export { ApiError }

/**
 * The demo tree renders the same pages against `/api/demo`, which needs no
 * token and refuses writes. The path decides, so no page has to know.
 */
const inDemo = () => typeof window !== 'undefined' && window.location.pathname.startsWith('/demo')

/** The current Firebase ID token, optionally force-refreshed. Null when signed out. */
const currentToken = (forceRefresh = false) => currentIdToken(forceRefresh)

/** Full-page redirect so every cache and in-flight query is dropped with it. */
function redirectToSignIn(): void {
  if (typeof window === 'undefined') return
  const { pathname, search } = window.location
  if (pathname === '/auth') return
  window.location.assign(`/auth?next=${encodeURIComponent(pathname + search)}`)
}

async function endSession(): Promise<void> {
  await signOutFromFirebase().catch(() => undefined)
  redirectToSignIn()
}

async function send(path: string, init: RequestInitWithJson | undefined, token: string | null): Promise<Response> {
  const { json, ...rest } = init ?? {}
  return fetch(`/api${inDemo() ? '/demo' : ''}${path}`, {
    credentials: 'same-origin',
    ...rest,
    headers: {
      accept: 'application/json',
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(rest.headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
}

/**
 * Every request carries the Firebase ID token. The retry rule lives in
 * `request.ts`; this wires it to the Firebase session.
 */
export async function api<T>(path: string, init?: RequestInitWithJson): Promise<T> {
  if (inDemo()) {
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      throw new ApiError(403, 'The demo is read-only. Create a free account to make changes.', 'read_only_demo')
    }
    // No token and no 401 handling here: the demo route never asks for one.
    return parseResponse<T>(await send(path, init, null))
  }

  return request<T>(path, init, { send, token: currentToken, endSession })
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

/** The Overview getting-started card: derived steps plus the dismissal flag. */
export const useChecklist = () =>
  useQuery({ queryKey: ['checklist'], queryFn: () => api<Checklist>('/checklist'), staleTime: 30_000 })

export const useDismissChecklist = () =>
  useApiMutation(() => api('/checklist/dismiss', { method: 'POST' }), ['checklist'])

/** The free-plan meters; refreshed often so a cap is visible before it is hit. */
export const useUsage = () =>
  useQuery({ queryKey: ['usage'], queryFn: () => api<Usage>('/usage'), staleTime: 30_000 })
export const useOverview = () => useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/overview') })

export interface ContactsQuery {
  q?: string
  status?: string
  companyId?: string
  sort?: 'activity' | 'name'
  page?: number
  pageSize?: number
  /** A saved segment; the server merges its filters into this request. */
  segment?: string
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
  customFields?: CustomField[]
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
  customFields?: CustomField[]
}
export const useCompany = (id: string | undefined) =>
  useQuery({
    queryKey: ['company', id],
    queryFn: () => api<CompanyDetailData>(`/companies/${id}`),
    enabled: Boolean(id),
  })

export type DealBoard = { items: Deal[]; hasMore: Record<string, boolean>; perStage: number; pipelineId: string; stages: Pipeline['stages'] }
const dealScope = (pipelineId?: string, rotting?: boolean) =>
  `${pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : ''}${rotting ? '&rotting=1' : ''}`

export const useDealsBoard = (perStage = 60, enabled = true, pipelineId?: string, rotting?: boolean) =>
  useQuery({
    queryKey: ['deals-board', perStage, pipelineId ?? 'default', Boolean(rotting)],
    queryFn: () => api<DealBoard>(`/deals?perStage=${perStage}${dealScope(pipelineId, rotting)}`),
    enabled,
  })

export const useDealsList = (page: number, pageSize = 50, pipelineId?: string, rotting?: boolean) =>
  useQuery({
    queryKey: ['deals-list', page, pageSize, pipelineId ?? 'default', Boolean(rotting)],
    queryFn: () => api<Page<Deal>>(`/deals?view=list&page=${page}&pageSize=${pageSize}${dealScope(pipelineId, rotting)}`),
    placeholderData: (previous) => previous,
  })

export type StageSlice = { items: Deal[]; nextCursor: string | null }
export const fetchStageSlice = (stage: string, cursor: string, limit = 50, pipelineId?: string) =>
  api<StageSlice>(
    `/deals?stage=${stage}&limit=${limit}&cursor=${encodeURIComponent(cursor)}${pipelineId ? `&pipelineId=${encodeURIComponent(pipelineId)}` : ''}`,
  )

// Custom fields ---------------------------------------------------------------

export const useCustomFields = (entity?: CustomFieldEntity) =>
  useQuery({
    queryKey: ['custom-fields', entity ?? 'all'],
    queryFn: () => api<{ items: CustomField[] }>(`/custom-fields${entity ? `?entity=${entity}` : ''}`),
    staleTime: 60_000,
  })

// Pipelines -------------------------------------------------------------------

export type PipelineForecast = { openCount: number; openValue: number; weightedValue: number }
export type PipelineWithForecast = Pipeline & { forecast: PipelineForecast }

export const usePipelines = () =>
  useQuery({ queryKey: ['pipelines'], queryFn: () => api<{ items: PipelineWithForecast[] }>('/pipelines'), staleTime: 60_000 })

// Web-to-lead forms -----------------------------------------------------------

export const useLeadForms = () =>
  useQuery({ queryKey: ['lead-forms'], queryFn: () => api<{ items: LeadForm[] }>('/lead-forms') })

export const useLeadFormSubmissions = (formId: string | null) =>
  useQuery({
    queryKey: ['lead-form-submissions', formId],
    queryFn: () => api<{ items: LeadFormSubmission[] }>(`/lead-forms/${formId}/submissions`),
    enabled: Boolean(formId),
  })

// Automation ------------------------------------------------------------------

export const useEmailTemplates = () =>
  useQuery({ queryKey: ['email-templates'], queryFn: () => api<{ items: EmailTemplate[] }>('/email-templates'), staleTime: 60_000 })

export const useSequences = () =>
  useQuery({ queryKey: ['sequences'], queryFn: () => api<{ items: Sequence[] }>('/sequences'), staleTime: 30_000 })

export const useEnrollments = (target: { contactId?: string; dealId?: string }) =>
  useQuery({
    queryKey: ['enrollments', target.contactId ?? '', target.dealId ?? ''],
    queryFn: () => api<{ items: SequenceEnrollment[] }>(`/sequences/enrollments?${qs(target)}`),
    enabled: Boolean(target.contactId || target.dealId),
  })

/** Polled by the shell: a mention shows up within one 30-second cycle. */
export const useNotifications = () =>
  useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ items: Notification[]; unread: number }>('/notifications'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  })

// Forecast, goals and audit ----------------------------------------------------

export const useForecast = (period: ForecastPeriod) =>
  useQuery({ queryKey: ['forecast', period], queryFn: () => api<Forecast>(`/forecast?period=${period}`), staleTime: 30_000 })

export const useGoals = (period: ForecastPeriod) =>
  useQuery({ queryKey: ['goals', period], queryFn: () => api<{ items: Goal[] }>(`/goals?period=${period}`) })

export interface AuditQuery {
  page: number
  action?: string
  actorId?: string
}

export const useAudit = (query: AuditQuery, enabled = true) =>
  useQuery({
    queryKey: ['audit', query.page, query.action ?? '', query.actorId ?? ''],
    queryFn: () =>
      api<Page<AuditEvent>>(
        `/audit?page=${query.page}${query.action ? `&action=${encodeURIComponent(query.action)}` : ''}${query.actorId ? `&actorId=${encodeURIComponent(query.actorId)}` : ''}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  })

// Sharing, webhooks and AI -----------------------------------------------------

export const useShareLinks = () =>
  useQuery({ queryKey: ['share-links'], queryFn: () => api<{ items: ShareLink[] }>('/share-links') })

export const useWebhooks = () =>
  useQuery({ queryKey: ['webhooks'], queryFn: () => api<{ items: Webhook[] }>('/webhooks') })

export const requestAiDraft = (input: { type: 'followup' | 'summary' | 'next_step'; recordType: 'deal' | 'company'; recordId: string }) =>
  api<AiDraft>('/ai/draft', { method: 'POST', json: input })

// Duplicates ------------------------------------------------------------------

export type DuplicateRecord = { id: string; name: string; email: string | null; phone: string | null; domain: string | null; hue: number }
export type DuplicateCluster = { key: string; reason: 'email' | 'phone' | 'domain' | 'name'; records: DuplicateRecord[] }

export const useDuplicates = (entity: 'contacts' | 'companies') =>
  useQuery({ queryKey: ['duplicates', entity], queryFn: () => api<{ entity: string; scanned: number; clusters: DuplicateCluster[] }>(`/duplicates?entity=${entity}`) })

export type DealDetailData = {
  deal: Deal
  activities: Activity[]
  activityTotal: number
  files: StoredFile[]
  stages?: Pipeline['stages']
  customFields?: CustomField[]
}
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

/** Downloads the CSV export with the same token the JSON client uses. */
export async function exportCsv(entity: 'contacts' | 'companies' | 'deals'): Promise<Blob> {
  const path = `/export/${entity}.csv`
  const first = await send(path, undefined, await currentToken())
  const response = first.status === 401 ? await send(path, undefined, await currentToken(true)) : first
  if (!response.ok) throw new ApiError(response.status, 'The export could not be generated.')
  return response.blob()
}

/** Downloads the whole workspace as one JSON document. */
export async function exportWorkspaceBackup(): Promise<Blob> {
  const path = '/export/workspace.json'
  const first = await send(path, undefined, await currentToken())
  const response = first.status === 401 ? await send(path, undefined, await currentToken(true)) : first
  if (!response.ok) throw new ApiError(response.status, 'The backup could not be generated.')
  return response.blob()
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
