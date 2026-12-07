import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Database } from 'lucide-react'
import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'

import { Shell } from './components/Shell'
import { ErrorState, Spinner, ToastProvider } from './components/ui'
import { useMe } from './lib/api'
import { AuthProvider, useAuth } from './lib/auth'
import { AuthPage } from './pages/AuthPage'
import { InvitePage } from './pages/InvitePage'
import { Landing } from './pages/Landing'

// Each route is its own chunk: the shell and the gate stay small, and the board
// (drag-and-drop), the charts and the forms only load when a page needs them.
const Overview = lazy(() => import('./pages/Overview').then((m) => ({ default: m.Overview })))
const Contacts = lazy(() => import('./pages/Contacts').then((m) => ({ default: m.Contacts })))
const ContactDetail = lazy(() => import('./pages/ContactDetail').then((m) => ({ default: m.ContactDetail })))
const Companies = lazy(() => import('./pages/Companies').then((m) => ({ default: m.Companies })))
const CompanyDetail = lazy(() => import('./pages/CompanyDetail').then((m) => ({ default: m.CompanyDetail })))
const Deals = lazy(() => import('./pages/Deals').then((m) => ({ default: m.Deals })))
const Tasks = lazy(() => import('./pages/Tasks').then((m) => ({ default: m.Tasks })))
const SearchResults = lazy(() => import('./pages/SearchResults').then((m) => ({ default: m.SearchResults })))
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })))
const Onboarding = lazy(() => import('./pages/Onboarding').then((m) => ({ default: m.Onboarding })))
const Trash = lazy(() => import('./pages/Trash').then((m) => ({ default: m.Trash })))
// The platform console is its own shell: it must not mount the tenant app's
// workspace providers, because an operator may not be a member anywhere.
const Platform = lazy(() => import('./pages/Platform').then((m) => ({ default: m.Platform })))

const client = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } },
})

// The demo reads a different workspace, so it gets its own cache: nothing from
// the demo can be shown inside a signed-in app (or the other way round).
const demoClient = new QueryClient({
  defaultOptions: { queries: { retry: 0, refetchOnWindowFocus: false, staleTime: 30_000 } },
})

function SetupNeeded({ message }: { message: string }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-md text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-card bg-surface-2 text-muted">
          <Database className="size-5" />
        </div>
        <h1 className="mt-4 text-[20px] font-semibold tracking-tight">Almost there</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">{message}</p>
        <p className="mt-4 text-[13px] text-faint">
          Create the D1 database and R2 bucket from wrangler.jsonc, run `npm run migrate`, then
          reload this page.
        </p>
      </div>
    </div>
  )
}

function RouteFallback() {
  return (
    <div className="grid h-full min-h-[240px] place-items-center" role="status" aria-label="Loading page">
      <Spinner />
    </div>
  )
}

/** The loading skeleton shown while Firebase restores the session. */
function BootSkeleton() {
  return (
    <div className="flex h-full flex-col bg-bg" role="status" aria-label="Loading">
      <div className="flex flex-1">
        <div className="hidden w-[236px] shrink-0 flex-col gap-2 p-3 lg:flex">
          <div className="h-10 animate-pulse rounded-control bg-raised/70" />
          <div className="h-9 animate-pulse rounded-control bg-raised/50" />
          <div className="mt-2 flex flex-col gap-1.5">
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className="h-8 animate-pulse rounded-control bg-raised/40" />
            ))}
          </div>
        </div>
        <div className="flex-1 p-2">
          <div className="h-full animate-pulse rounded-card bg-surface/70" />
        </div>
      </div>
      <span className="sr-only">Loading your workspace…</span>
    </div>
  )
}

/**
 * Signed-in gate. Until Firebase reports the restored session there is nothing
 * to decide, so the skeleton shows instead of a redirect flash.
 */
function RequireAuth() {
  const { user, ready } = useAuth()
  const location = useLocation()
  if (!ready) return <BootSkeleton />
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/auth?next=${next}`} replace />
  }
  return <Outlet />
}

/**
 * The workspace gate: picks between the app and onboarding from the resolved
 * membership. Only an owner is sent through onboarding — somebody who accepted
 * an invitation into a workspace that is still being set up must not be asked
 * to name it.
 */
function WorkspaceGate() {
  const me = useMe()
  if (me.isLoading) return <BootSkeleton />
  if (me.error) return <SetupNeeded message={me.error.message} />
  if (!me.data) return <BootSkeleton />
  if (!me.data.workspace.onboarded && me.data.workspace.role === 'owner') {
    return <Navigate to="/onboarding" replace />
  }
  return <Outlet />
}

/** `/` is the marketing page for visitors and the dashboard for members. */
function HomeRoute() {
  const { user, ready } = useAuth()
  if (!ready) return <BootSkeleton />
  return user ? <Navigate to="/overview" replace /> : <Landing />
}

function DemoGate() {
  const me = useMe()
  if (me.isLoading) return <BootSkeleton />
  if (me.error) {
    return (
      <div className="grid h-full place-items-center bg-bg p-6">
        <div className="w-full max-w-md rounded-card border border-line bg-surface">
          <ErrorState error={me.error} onRetry={() => void me.refetch()} />
        </div>
      </div>
    )
  }
  return <Outlet />
}

/** The public demo: the same pages, against `/api/demo`, with writes refused. */
function DemoApp() {
  return (
    <QueryClientProvider client={demoClient}>
      <Routes>
        <Route element={<DemoGate />}>
          <Route element={<Shell />}>
            <Route index element={<Overview />} />
            <Route path="contacts" element={<Contacts />} />
            <Route path="contacts/:id" element={<ContactDetail />} />
            <Route path="companies" element={<Companies />} />
            <Route path="companies/:id" element={<CompanyDetail />} />
            <Route path="deals" element={<Deals />} />
            <Route path="tasks" element={<Tasks />} />
            <Route path="search" element={<SearchResults />} />
            <Route path="*" element={<Navigate to="/demo" replace />} />
          </Route>
        </Route>
      </Routes>
    </QueryClientProvider>
  )
}

function AppRoutes() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        {/* Public */}
        <Route path="/" element={<HomeRoute />} />
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/demo/*" element={<DemoApp />} />

        {/* Signed in, but the workspace may still need onboarding */}
        <Route element={<RequireAuth />}>
          <Route path="/onboarding" element={<Onboarding />} />
          <Route path="/platform" element={<Platform />} />
          <Route element={<WorkspaceGate />}>
            <Route element={<Shell />}>
              <Route path="/overview" element={<Overview />} />
              <Route path="/contacts" element={<Contacts />} />
              <Route path="/contacts/:id" element={<ContactDetail />} />
              <Route path="/companies" element={<Companies />} />
              <Route path="/companies/:id" element={<CompanyDetail />} />
              <Route path="/deals" element={<Deals />} />
              <Route path="/tasks" element={<Tasks />} />
              <Route path="/search" element={<SearchResults />} />
              <Route path="/trash" element={<Trash />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/overview" replace />} />
            </Route>
          </Route>
        </Route>
      </Routes>
    </Suspense>
  )
}

export function App() {
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <BrowserRouter>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  )
}
