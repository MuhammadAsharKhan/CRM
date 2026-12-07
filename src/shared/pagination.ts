// Paging contract shared by the Worker routes and the app hooks.

export const DEFAULT_PAGE_SIZE = 25
export const MAX_PAGE_SIZE = 100

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

export interface Paging {
  page: number
  pageSize: number
  offset: number
}

/**
 * Reads `page`/`pageSize` from a query string. Always returns a bounded,
 * non-negative window so no endpoint can be asked for an unbounded list.
 */
export function readPaging(params: URLSearchParams, fallback = DEFAULT_PAGE_SIZE): Paging {
  const rawSize = Number(params.get('pageSize') ?? fallback)
  const pageSize = Number.isFinite(rawSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(rawSize)))
    : fallback
  const rawPage = Number(params.get('page') ?? 0)
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 0
  return { page, pageSize, offset: page * pageSize }
}

export function pageOf<T>(items: T[], total: number, paging: Paging): Page<T> {
  return {
    items,
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + items.length < total,
  }
}
