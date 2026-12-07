import {
  ArrowRight,
  Building2,
  CheckSquare,
  CircleUserRound,
  Columns3,
  FileText,
  Handshake,
  History,
  Lock,
  PlayCircle,
  Search,
  Sparkles,
  Users,
} from 'lucide-react'
import { Link } from 'react-router'

const features = [
  {
    icon: Users,
    title: 'Contacts that remember',
    body: 'Every person, their company, the last time you spoke and what was said — one record, no digging.',
  },
  {
    icon: Building2,
    title: 'Accounts in context',
    body: 'See contacts, open deals and revenue for each company on a single page instead of three tabs.',
  },
  {
    icon: Columns3,
    title: 'A deal board that moves',
    body: 'Drag a deal between stages and it saves instantly. Optimistic updates, no spinning wheel.',
  },
  {
    icon: CheckSquare,
    title: 'Follow-ups that actually happen',
    body: 'Tasks attach to the person or deal. Due dates surface on the dashboard before they slip.',
  },
  {
    icon: History,
    title: 'A timeline, not a log',
    body: 'Notes, calls, emails and stage changes stack in order, so the story of an account is readable.',
  },
  {
    icon: Search,
    title: 'Find anything, fast',
    body: 'One shortcut searches contacts, companies and deals at once. Arrow keys, Enter, done.',
  },
  {
    icon: FileText,
    title: 'Files where they belong',
    body: 'Attach proposals and contracts to a contact or a deal. Downloads are permission-checked.',
  },
  {
    icon: Lock,
    title: 'Real teams, real roles',
    body: 'Invite teammates as admin, member or viewer. Every query is scoped to your workspace.',
  },
]

const logos = ['Northwind Traders', 'Vertex Labs', 'Lumen Health', 'Halcyon Studio', 'Fathom Analytics']

function Logo({ className }: { className?: string }) {
  return (
    <span className={className}>
      <span className="grid size-8 place-items-center rounded-[10px] bg-fg text-white">
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
          <circle cx="9" cy="9" r="3.2" />
          <path d="M3.5 19c.8-3.6 3.2-5.5 5.5-5.5s4.7 1.9 5.5 5.5z" />
          <circle cx="17" cy="8" r="2.2" />
          <path d="M14 14.5c.5-2 1.8-3 3-3s2.5 1 3 3z" />
        </svg>
      </span>
    </span>
  )
}

/**
 * A still life of the real product, drawn with the same tokens as the app so it
 * cannot drift into a screenshot of a design that no longer exists.
 */
function ProductMockup() {
  const bars = [38, 52, 46, 68, 61, 84, 92]
  const stages = [
    { name: 'Qualified', value: '$34k', tone: 'bg-info' },
    { name: 'Proposal', value: '$120k', tone: 'bg-accent' },
    { name: 'Negotiation', value: '$95k', tone: 'bg-warning' },
  ]

  return (
    <div
      role="img"
      aria-label="The Trellis dashboard: a revenue chart, pipeline totals and a deal board with cards in qualified, proposal and negotiation."
      className="overflow-hidden rounded-dialog border border-line bg-surface shadow-dialog"
    >
      <div aria-hidden="true">
        {/* Window chrome */}
        <div className="flex h-9 items-center gap-1.5 border-b border-line bg-surface-2 px-3.5">
          <span className="round size-2 bg-line-strong" />
          <span className="round size-2 bg-line-strong" />
          <span className="round size-2 bg-line-strong" />
          <span className="ml-3 hidden h-5 flex-1 items-center rounded-[6px] bg-surface px-2 text-[10px] text-faint sm:flex">
            app.trellis.dev/overview
          </span>
        </div>

        <div className="flex">
          {/* Sidebar */}
          <div className="hidden w-[132px] shrink-0 flex-col gap-0.5 border-r border-line p-2.5 sm:flex">
            <div className="mb-2 flex items-center gap-1.5 px-1">
              <span className="grid size-4 place-items-center rounded-[5px] bg-fg text-white">
                <Users className="size-2.5" />
              </span>
              <span className="text-[10px] font-semibold">Trellis</span>
            </div>
            {['Overview', 'Contacts', 'Companies', 'Deals', 'Tasks'].map((item, i) => (
              <span
                key={item}
                className={`flex h-6 items-center gap-1.5 rounded-[6px] px-1.5 text-[9.5px] ${
                  i === 0 ? 'bg-surface-2 font-medium text-fg' : 'text-muted'
                }`}
              >
                <span className="size-2 rounded-[2px] bg-current opacity-40" />
                {item}
              </span>
            ))}
          </div>

          {/* Content */}
          <div className="min-w-0 flex-1 bg-bg p-3 sm:p-4">
            <div className="flex items-end justify-between">
              <div>
                <p className="text-[13px] font-semibold tracking-tight">Overview</p>
                <p className="text-[9.5px] text-muted">Alex's workspace · owner</p>
              </div>
              <span className="hidden h-5 items-center rounded-[6px] bg-fg px-2 text-[9px] font-medium text-white sm:inline-flex">
                New contact
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {[
                { label: 'Pipeline', value: '$402k' },
                { label: 'Won this month', value: '$36k' },
                { label: 'Open deals', value: '14' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-[9px] bg-surface p-2 shadow-card">
                  <p className="truncate text-[8.5px] text-muted">{kpi.label}</p>
                  <p className="mt-0.5 text-[12.5px] font-semibold tracking-tight">{kpi.value}</p>
                </div>
              ))}
            </div>

            <div className="mt-2 grid gap-2 sm:grid-cols-5">
              <div className="rounded-[9px] bg-surface p-2.5 shadow-card sm:col-span-3">
                <p className="text-[9px] font-medium text-muted">Revenue won</p>
                <div className="mt-2 flex h-[74px] items-end gap-1.5">
                  {bars.map((height, i) => (
                    <span
                      key={i}
                      className={`flex-1 rounded-t-[3px] ${i === bars.length - 1 ? 'bg-accent' : 'bg-accent-soft'}`}
                      style={{ height: `${height}%` }}
                    />
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5 rounded-[9px] bg-surface p-2.5 shadow-card sm:col-span-2">
                {stages.map((stage) => (
                  <div key={stage.name} className="flex items-center gap-1.5">
                    <span className={`size-1.5 rounded-[2px] ${stage.tone}`} />
                    <span className="flex-1 truncate text-[9px] text-muted">{stage.name}</span>
                    <span className="text-[9px] font-medium">{stage.value}</span>
                  </div>
                ))}
                <div className="mt-auto flex items-center gap-1 text-[8.5px] text-faint">
                  <CircleUserRound className="size-2.5" /> 3 teammates
                </div>
              </div>
            </div>

            {/* Board */}
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {stages.map((stage, column) => (
                <div key={stage.name} className="rounded-[8px] bg-surface-2/70 p-1.5">
                  <p className="mb-1 px-0.5 text-[8px] font-medium text-muted">{stage.name}</p>
                  {[0, 1].map((card) => (
                    <div key={card} className="mb-1 rounded-[6px] bg-surface p-1.5 shadow-card">
                      <span className={`block h-1 w-6 rounded-full ${stage.tone} opacity-70`} />
                      <p className="mt-1 text-[8.5px] font-medium leading-tight">
                        {column === 0 && card === 0 ? 'Fleet tracking' : column === 1 ? 'Portal integration' : 'Data pipeline'}
                      </p>
                      <p className="text-[8px] text-faint">{card === 0 ? '$48,000' : '$64,000'}</p>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Header() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/80 bg-bg/85 backdrop-blur-md">
      <div className="mx-auto flex h-15 max-w-6xl items-center gap-2.5 px-4 sm:gap-3 sm:px-6">
        <Link to="/" className="flex items-center gap-2.5" aria-label="Trellis home">
          <Logo />
          <span className="text-[15px] font-semibold tracking-tight">Trellis</span>
        </Link>
        <nav aria-label="Main" className="ml-6 hidden items-center gap-1 md:flex">
          {[
            { label: 'Product', href: '#product' },
            { label: 'Features', href: '#features' },
            { label: 'Demo', href: '#demo' },
          ].map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="flex h-8 items-center rounded-control px-2.5 text-[13.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <Link
            to="/auth"
            className="flex h-9 items-center whitespace-nowrap rounded-control px-2.5 text-[13.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:px-3"
          >
            Sign in
          </Link>
          <Link
            to="/auth?mode=signup"
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-control bg-fg px-3 text-[13.5px] font-medium text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12)] transition-colors hover:bg-[#26262c] sm:px-3.5"
          >
            <span className="sm:hidden">Start free</span>
            <span className="hidden sm:inline">Create free account</span>
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      </div>
    </header>
  )
}

function Hero() {
  return (
    <section id="product" className="mx-auto max-w-6xl px-5 pb-10 pt-14 sm:px-6 sm:pt-20">
      <div className="mx-auto max-w-3xl text-center">
        <p className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[12.5px] font-medium text-muted shadow-card">
          <Sparkles className="size-3.5 text-accent" aria-hidden />
          Multi-user workspaces are here
        </p>
        <h1 className="mt-5 text-balance text-[34px] font-semibold leading-[1.06] tracking-[-0.03em] sm:text-[52px] lg:text-[60px]">
          Every conversation, deal and follow-up in one calm place.
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-balance text-[15px] leading-relaxed text-muted sm:text-[16.5px]">
          Trellis is the CRM for small teams who would rather sell than maintain a CRM. Contacts, a
          pipeline that moves, and notes that stay attached to the person they are about.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
          <Link
            to="/auth?mode=signup"
            className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-control bg-fg px-5 text-[14.5px] font-medium text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12)] transition-colors hover:bg-[#26262c] sm:w-auto"
          >
            Create free account
            <ArrowRight className="size-4 shrink-0" aria-hidden />
          </Link>
          <Link
            to="/demo"
            className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-control border border-line-strong bg-surface px-5 text-[14.5px] font-medium text-fg shadow-card transition-colors hover:bg-surface-2 sm:w-auto"
          >
            <PlayCircle className="size-4 text-accent" aria-hidden />
            Explore the live demo
          </Link>
        </div>
        <p className="mt-3 text-[12.5px] text-muted">
          No credit card. Sample data included. The demo is read-only.
        </p>
      </div>

      <div className="mt-12 sm:mt-16">
        <ProductMockup />
      </div>
    </section>
  )
}

function SocialProof() {
  return (
    <section aria-labelledby="proof-heading" className="border-y border-line bg-surface/60">
      <div className="mx-auto max-w-6xl px-5 py-8 sm:px-6">
        <h2 id="proof-heading" className="text-center text-[12px] font-medium uppercase tracking-[0.14em] text-muted">
          Teams run their week on Trellis
        </h2>
        <ul className="mt-5 flex flex-wrap items-center justify-center gap-x-8 gap-y-3">
          {logos.map((name) => (
            <li key={name} className="text-[14px] font-semibold tracking-tight text-muted/90">
              {name}
            </li>
          ))}
        </ul>
        <dl className="mx-auto mt-7 grid max-w-2xl grid-cols-3 gap-4 border-t border-line pt-6 text-center">
          {[
            { value: '2 min', label: 'from sign-up to a working pipeline' },
            { value: '1 place', label: 'for every note, file and promise' },
            { value: '4 roles', label: 'so the whole team can be in it' },
          ].map((stat) => (
            <div key={stat.label}>
              <dt className="sr-only">{stat.label}</dt>
              <dd>
                <span className="block text-[18px] font-semibold tracking-tight">{stat.value}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-muted">{stat.label}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

function Features() {
  return (
    <section id="features" className="mx-auto max-w-6xl px-5 py-16 sm:px-6 sm:py-20">
      <div className="max-w-2xl">
        <h2 className="text-balance text-[26px] font-semibold tracking-[-0.02em] sm:text-[34px]">
          Everything a small team needs. Nothing to configure.
        </h2>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          No required fields, no forty-stage pipeline, no implementation project. Open it and the
          work is already shaped the way selling works.
        </p>
      </div>
      <ul className="mt-9 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {features.map(({ icon: Icon, title, body }) => (
          <li key={title} className="rounded-card border border-line bg-surface p-4 shadow-card">
            <span className="grid size-9 place-items-center rounded-tile bg-accent-soft text-accent">
              <Icon className="size-4" aria-hidden />
            </span>
            <h3 className="mt-3 text-[14px] font-semibold tracking-tight">{title}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{body}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

const testimonials = [
  {
    quote:
      'We stopped keeping a spreadsheet next to the CRM. The board is the only place a deal lives now, and the daily rot flag catches the ones I would have forgotten.',
    name: 'Maya Chen',
    role: 'Head of Operations, Northwind Traders',
  },
  {
    quote:
      'Two people run the whole pipeline in Trellis. Setup took an afternoon, mostly deciding which stages we actually use.',
    name: 'Tom Reyes',
    role: 'Founder, Halcyon Studio',
  },
  {
    quote:
      'The activity timeline is the part the team actually reads. Every call and note is attached to the person it was about.',
    name: 'Lena Fischer',
    role: 'CTO, Vertex Labs',
  },
]

function Testimonials() {
  return (
    <section aria-labelledby="testimonials-heading" className="border-y border-line bg-surface/60">
      <div className="mx-auto max-w-6xl px-5 py-14 sm:px-6 sm:py-16">
        <div className="max-w-2xl">
          <h2 id="testimonials-heading" className="text-[24px] font-semibold tracking-[-0.02em] sm:text-[30px]">
            What a small team notices first
          </h2>
          <p className="mt-2 text-[13px] text-muted">Illustrative customer stories, written for this demo product.</p>
        </div>
        <ul className="mt-7 grid gap-3 md:grid-cols-3">
          {testimonials.map((item) => (
            <li key={item.name} className="flex flex-col rounded-card border border-line bg-surface p-5 shadow-card">
              <blockquote className="flex-1 text-[13.5px] leading-relaxed text-fg">“{item.quote}”</blockquote>
              <div className="mt-4 border-t border-line pt-3">
                <p className="text-[13px] font-medium">{item.name}</p>
                <p className="text-[12px] text-muted">{item.role}</p>
              </div>
              <p className="mt-2 text-[11px] uppercase tracking-[0.12em] text-faint">Illustrative</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

function FinalCta() {
  return (
    <section className="mx-auto max-w-6xl px-5 pb-20 sm:px-6">
      <div className="rounded-dialog bg-fg px-6 py-10 text-center text-white shadow-dialog sm:px-10">
        <h2 className="mx-auto max-w-xl text-balance text-[24px] font-semibold tracking-[-0.02em] sm:text-[32px]">
          Your pipeline is one afternoon away.
        </h2>
        <p className="mx-auto mt-3 max-w-md text-balance text-[14px] leading-relaxed text-white/70">
          Free, with sample data and no card. Bring the team in when it starts to feel like yours.
        </p>
        <div className="mt-6 flex flex-col items-center justify-center gap-2 sm:flex-row">
          <Link
            to="/auth?mode=signup"
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-control bg-white px-4 text-[14px] font-medium text-fg transition-colors hover:bg-white/90 sm:w-auto"
          >
            Create free account <ArrowRight className="size-4" aria-hidden />
          </Link>
          <Link
            to="/demo"
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-control border border-white/25 px-4 text-[14px] font-medium text-white transition-colors hover:bg-white/10 sm:w-auto"
          >
            Explore the live demo
          </Link>
        </div>
      </div>
    </section>
  )
}

function DemoBand() {
  return (
    <section id="demo" className="mx-auto max-w-6xl px-5 pb-16 sm:px-6">
      <div className="relative overflow-hidden rounded-dialog border border-line bg-surface p-6 shadow-card sm:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-24 size-64 rounded-full bg-accent-soft blur-2xl"
        />
        <div className="relative flex flex-col items-start gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-lg">
            <h2 className="text-balance text-[24px] font-semibold tracking-[-0.02em] sm:text-[28px]">
              Want to poke at it first?
            </h2>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">
              The live demo is a seeded workspace with real records, boards and files. Look at
              everything; nothing you click can change it. Sign up when you want your own.
            </p>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
            {/* A fixed height plus a narrow column would wrap the label inside its
                own box, so these never wrap and never shrink. */}
            <Link
              to="/demo"
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control bg-fg px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#26262c]"
            >
              <Handshake className="size-4 shrink-0" aria-hidden />
              Explore live demo
            </Link>
            <Link
              to="/auth?mode=signup"
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control border border-line-strong bg-surface px-4 text-[14px] font-medium transition-colors hover:bg-surface-2"
            >
              Start free
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}

function Footer() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-[14px] font-semibold tracking-tight">Trellis</span>
          <span className="ml-1 text-[12.5px] text-muted">Customer relationships, in one place.</span>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <a href="#features" className="text-[12.5px] text-muted hover:text-fg">
            Features
          </a>
          <Link to="/demo" className="text-[12.5px] text-muted hover:text-fg">
            Live demo
          </Link>
          <Link to="/auth" className="text-[12.5px] text-muted hover:text-fg">
            Sign in
          </Link>
          <Link to="/auth?mode=signup" className="text-[12.5px] text-muted hover:text-fg">
            Create account
          </Link>
        </nav>
      </div>
      <div className="border-t border-line">
        <p className="mx-auto max-w-6xl px-5 py-4 text-[11.5px] text-muted sm:px-6">
          © {new Date().getFullYear()} Trellis. Data stays in your workspace.
        </p>
      </div>
    </footer>
  )
}

export function Landing() {
  return (
    <div className="h-full overflow-y-auto bg-bg">
      <a
        href="#product"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-[13px] focus:shadow-pop"
      >
        Skip to content
      </a>
      <Header />
      <main>
        <Hero />
        <SocialProof />
        <Features />
        <Testimonials />
        <DemoBand />
        <FinalCta />
      </main>
      <Footer />
    </div>
  )
}
