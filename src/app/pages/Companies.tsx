import { Building2, Plus, Search, Upload } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { DuplicatesBanner } from '../components/Duplicates'
import { CompanyForm } from '../components/forms'
import { ExportButton, ImportDialog } from '../components/ImportExport'
import { Pagination } from '../components/Pagination'
import { Button, CompanyMark, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton } from '../components/ui'
import { useCompanies } from '../lib/api'
import { moneyCompact } from '../lib/format'
import { useHref } from '../lib/nav'

export function Companies() {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<'name' | 'recent'>('name')
  const [page, setPage] = useState(0)
  const { data, isLoading, error, refetch } = useCompanies({ q, sort, page })
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const navigate = useNavigate()
  const href = useHref()

  return (
    <div className="mx-auto max-w-[1200px] p-5 sm:p-8">
      <PageHeader
        title="Companies"
        subtitle={data ? `${data.total} ${data.total === 1 ? 'company' : 'companies'}` : undefined}
        actions={
          <>
            <ExportButton entity="companies" />
            <Button onClick={() => setImporting(true)}>
              <Upload />
              Import
            </Button>
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus />
              New company
            </Button>
          </>
        }
      />
      <DuplicatesBanner entity="companies" />
      <ImportDialog entity="companies" open={importing} onClose={() => setImporting(false)} />
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[240px] max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <Input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setPage(0)
            }}
            placeholder="Search companies"
            className="pl-9"
          />
        </div>
        <Select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as 'name' | 'recent')
            setPage(0)
          }}
          className="w-[170px]"
        >
          <option value="name">Name</option>
          <option value="recent">Recently updated</option>
        </Select>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {isLoading && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[132px] rounded-card" />)}
        {data?.items.map((c) => (
          <Link
            key={c.id}
            to={href(`/companies/${c.id}`)}
            className="flex h-[132px] flex-col justify-between rounded-card border border-line bg-surface p-4 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
          >
            <div className="flex items-start gap-3">
              <CompanyMark name={c.name} hue={c.hue} size={40} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-semibold">{c.name}</p>
                <p className="truncate text-[12.5px] text-faint">{c.domain ?? c.industry ?? 'No website'}</p>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-2 text-[12.5px]">
              <div>
                <dt className="text-faint">People</dt>
                <dd className="mt-0.5 font-medium tabular-nums">{c.contactCount ?? 0}</dd>
              </div>
              <div>
                <dt className="text-faint">Open deals</dt>
                <dd className="mt-0.5 font-medium tabular-nums">{c.dealCount ?? 0}</dd>
              </div>
              <div>
                <dt className="text-faint">Pipeline</dt>
                <dd className="mt-0.5 font-medium tabular-nums">{moneyCompact(c.openValue ?? 0)}</dd>
              </div>
            </dl>
          </Link>
        ))}
      </div>
      {error && (
        <div className="mt-4 rounded-card border border-line">
          <ErrorState error={error} onRetry={() => void refetch()} />
        </div>
      )}
      {!error && data && data.items.length === 0 && (
        <EmptyState
          icon={<Building2 />}
          title={q ? 'No companies match' : 'No companies yet'}
          description={q ? 'Try a different name.' : 'Companies group contacts and deals together.'}
          action={
            !q && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus />
                New company
              </Button>
            )
          }
        />
      )}
      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="companies" />}
      <CompanyForm open={creating} onClose={() => setCreating(false)} onSaved={(c) => navigate(href(`/companies/${c.id}`))} />
    </div>
  )
}
