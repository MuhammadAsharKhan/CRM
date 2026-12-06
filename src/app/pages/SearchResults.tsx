import { ArrowLeft, Building2, Handshake, Search, Users } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { Pagination } from '../components/Pagination'
import { Avatar, CompanyMark, EmptyState, ErrorState, Input, PageHeader, Skeleton } from '../components/ui'
import { useSearchAll, type SearchType } from '../lib/api'
import { moneyCompact } from '../lib/format'
import { useHref } from '../lib/nav'
import { DEAL_STAGES } from '../../shared/types'

const tabs: { key: SearchType; label: string; icon: typeof Users }[] = [
  { key: 'contacts', label: 'Contacts', icon: Users },
  { key: 'companies', label: 'Companies', icon: Building2 },
  { key: 'deals', label: 'Deals', icon: Handshake },
]

export function SearchResults() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const href = useHref()
  const q = params.get('q') ?? ''
  const type = (params.get('type') as SearchType) ?? 'contacts'
  const page = Number(params.get('page') ?? 0)
  const [draft, setDraft] = useState(q)
  const { data, isLoading, error, refetch } = useSearchAll(type, q, page)

  function update(next: Record<string, string | undefined>) {
    const merged = new URLSearchParams(params)
    for (const [key, value] of Object.entries(next)) value ? merged.set(key, value) : merged.delete(key)
    if (!('page' in next)) merged.delete('page')
    setParams(merged, { replace: true })
  }

  return (
    <div className="mx-auto max-w-[900px] p-5 sm:p-8">
      <Link to={href('/overview')} className="inline-flex h-8 items-center gap-1.5 rounded-tile text-[13px] text-muted hover:text-fg">
        <ArrowLeft className="size-4" />
        Back
      </Link>
      <div className="mt-4">
        <PageHeader title={q ? `Results for “${q}”` : 'Search'} subtitle={data ? `${data.total} ${type}` : undefined} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          update({ q: draft.trim() || undefined })
        }}
        className="relative mt-5"
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Search" className="pl-9" />
      </form>

      <div className="mt-4 flex gap-1 rounded-control border border-line p-0.5">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => update({ type: key })}
            className={`inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-tile text-[12.5px] font-medium transition-colors ${
              type === key ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg'
            }`}
          >
            <Icon className="size-3.5" />
            {label}
          </button>
        ))}
      </div>

      <div className="mt-4 divide-y divide-line rounded-card border border-line">
        {isLoading && (
          <div className="flex flex-col gap-2 p-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-11 rounded-control" />
            ))}
          </div>
        )}
        {data?.items.map((hit) => (
          <button
            key={hit.id}
            type="button"
            onClick={() =>
              navigate(
                href(type === 'contacts' ? `/contacts/${hit.id}` : type === 'companies' ? `/companies/${hit.id}` : `/deals?deal=${hit.id}`),
              )
            }
            className="flex h-13 w-full items-center gap-3 px-3 text-left transition-colors hover:bg-surface-2/60"
          >
            {type === 'contacts' && <Avatar name={hit.name ?? 'Contact'} hue={hit.hue ?? 220} size={28} />}
            {type === 'companies' && <CompanyMark name={hit.name ?? 'Company'} hue={hit.hue ?? 220} size={28} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{type === 'deals' ? hit.title : hit.name}</span>
              <span className="block truncate text-[12px] text-faint">
                {type === 'contacts' ? (hit.companyName ?? hit.email ?? '') : type === 'companies' ? (hit.domain ?? hit.industry ?? '') : DEAL_STAGES.find((s) => s.key === hit.stage)?.label}
              </span>
            </span>
            {type === 'deals' && <span className="text-[13px] tabular-nums text-muted">{moneyCompact(hit.value ?? 0)}</span>}
          </button>
        ))}
        {error && <ErrorState error={error} onRetry={() => void refetch()} />}
        {!error && data && data.items.length === 0 && (
          <EmptyState icon={<Search />} title="No matches" description={q ? 'Try a different term.' : 'Type something to search.'} />
        )}
      </div>

      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(next) => update({ page: String(next) })} label={type} />}
    </div>
  )
}
