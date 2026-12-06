#!/usr/bin/env node
// Creates two fully populated demo workspaces in the local D1 database.
//
//   node scripts/seed-demo.mjs            → local D1 (Miniflare state)
//   node scripts/seed-demo.mjs --remote   → the deployed database
//
// The script is idempotent: it deletes the two workspaces (and their rows, by
// foreign key) before writing them again, so running it twice leaves the same
// two workspaces. The public `/demo` workspace is separate (`ws-demo`, created
// and reset by the Worker's nightly cron) and is never touched here.
//
// Files are seeded as rows only. Local Miniflare R2 cannot be written from a D1
// script, so the six attachments per workspace have metadata but no bytes; the
// upload flow in the app writes real objects.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const remote = process.argv.includes('--remote')
const DAY = 86_400_000
const now = Date.now()

const q = (value) => `'${String(value).replace(/'/g, "''")}'`
const date = (offsetDays) => new Date(now + offsetDays * DAY).toISOString().slice(0, 10)
const hue = (text) => {
  let h = 0
  for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

const WORKS_META = [
  {
    id: 'ws-acme-robotics',
    name: 'Acme Robotics',
    timezone: 'America/Los_Angeles',
    industry: 'industrial robotics',
    owner: { id: 'demo1-user', email: 'demo1@example.com', name: 'Alex Rivera' },
    teammate: { id: 'demo1-teammate', email: 'sam.okafor@acmerobotics.test', name: 'Sam Okafor' },
    companies: [
      ['Northwind Traders', 'northwind.com', 'Logistics', '200 to 500', 'Seattle, US'],
      ['Orbital Energy', 'orbital.energy', 'Energy', '1000+', 'Houston, US'],
      ['Helio Manufacturing', 'heliomfg.com', 'Manufacturing', '500 to 1000', 'Detroit, US'],
      ['Pacific Freight', 'pacificfreight.co', 'Logistics', '200 to 500', 'Long Beach, US'],
      ['Basalt Mining', 'basaltmining.com', 'Mining', '1000+', 'Denver, US'],
      ['Kestrel Aerospace', 'kestrelaero.com', 'Aerospace', '500 to 1000', 'Wichita, US'],
      ['Terraform Ag', 'terraformag.io', 'Agriculture', '50 to 200', 'Fresno, US'],
      ['Coldchain Labs', 'coldchainlabs.com', 'Cold storage', '200 to 500', 'Minneapolis, US'],
      ['Cobalt Motors', 'cobaltmotors.com', 'Automotive', '1000+', 'Troy, US'],
      ['Sundeck Solar', 'sundeck.solar', 'Energy', '50 to 200', 'Phoenix, US'],
      ['Ironline Rail', 'ironlinerail.com', 'Rail', '500 to 1000', 'Omaha, US'],
      ['Mesa Foods', 'mesafoods.com', 'Food processing', '200 to 500', 'Albuquerque, US'],
    ],
    dealTitles: [
      'Fleet tracking rollout',
      'Warehouse analytics pilot',
      'Platform licence renewal',
      'Line 4 automation retrofit',
      'Predictive maintenance add-on',
      'Multi-site rollout',
      'Developer seats expansion',
      'Safety compliance suite',
      'Cold storage sensors',
      'Conveyor upgrade',
      'Telemetry package',
      'Annual support renewal',
      'Training and onboarding',
      'Spare parts subscription',
      'Vision inspection pilot',
      'Ops dashboard licence',
      'Integration services',
      'Pilot extension',
    ],
    taskTitles: [
      'Send revised proposal',
      'Book technical deep-dive',
      'Share security questionnaire answers',
      'Prepare renewal summary',
      'Follow up on contract redlines',
      'Intro to customer success',
      'Confirm pilot start date',
      'Send case study from Northwind',
      'Review usage report before call',
      'Add second contact on the account',
      'Schedule factory walkthrough',
      'Chase MSA signature',
      'Plan Q1 training session',
      'Check spare parts inventory',
    ],
    sequences: ['Inbound trial follow-up', 'Post-install check-in'],
  },
  {
    id: 'ws-northwind-studio',
    name: 'Northwind Studio',
    timezone: 'Europe/Lisbon',
    industry: 'brand and product design',
    owner: { id: 'demo2-user', email: 'demo2@example.com', name: 'Inês Carvalho' },
    teammate: { id: 'demo2-teammate', email: 'jonas.weber@northwindstudio.test', name: 'Jonas Weber' },
    companies: [
      ['Halcyon Studio', 'halcyon.studio', 'Design', '10 to 50', 'Lisbon, PT'],
      ['Vertex Labs', 'vertexlabs.io', 'Software', '50 to 200', 'Berlin, DE'],
      ['Quill Press', 'quillpress.com', 'Media', '10 to 50', 'Melbourne, AU'],
      ['Lumen Health', 'lumenhealth.co', 'Healthcare', '500 to 1000', 'Boston, US'],
      ['Fathom Analytics', 'fathom.dev', 'Data', '50 to 200', 'Toronto, CA'],
      ['Meridian Bank', 'meridian.bank', 'Finance', '1000+', 'London, UK'],
      ['Atlas Coffee', 'atlascoffee.co', 'Hospitality', '10 to 50', 'Porto, PT'],
      ['Pine & Pine', 'pineandpine.com', 'Retail', '10 to 50', 'Copenhagen, DK'],
      ['Marrow Studio', 'marrow.studio', 'Architecture', '10 to 50', 'Amsterdam, NL'],
      ['Tidal Health', 'tidalhealth.io', 'Wellness', '50 to 200', 'Lisbon, PT'],
      ['Copperline', 'copperline.agency', 'Advertising', '50 to 200', 'Madrid, ES'],
      ['Nova Museum', 'novamuseum.org', 'Culture', '50 to 200', 'Rotterdam, NL'],
    ],
    dealTitles: [
      'Brand system refresh',
      'Website rebuild',
      'Packaging redesign',
      'Design retainer',
      'Product design sprint',
      'Design system audit',
      'Campaign landing pages',
      'Photography package',
      'Motion identity',
      'Annual report design',
      'Exhibition graphics',
      'App UI overhaul',
      'Content strategy',
      'Illustration set',
      'Naming workshop',
      'Print catalogue',
      'Customer portal design',
      'Retainer extension',
    ],
    taskTitles: [
      'Send brand questionnaire',
      'Book kickoff workshop',
      'Share moodboard v2',
      'Prepare scope options',
      'Follow up on contract redlines',
      'Intro to production partner',
      'Confirm print deadline',
      'Send case study to Atlas Coffee',
      'Review accessibility audit',
      'Add art director to the account',
      'Schedule photography day',
      'Chase signed SOW',
      'Plan handover session',
      'Check font licensing',
    ],
    sequences: ['New enquiry intro', 'Project handover follow-up'],
  },
]

const FIRST = ['Maya', 'Tom', 'Daniel', 'Lena', 'Sofia', 'Arjun', 'Grace', 'Jonas', 'Inês', 'Priya', 'Marcus', 'Lucas', 'Hannah', 'Omar', 'Charlotte', 'Felix', 'Amara', 'Eli', 'Nora', 'Sam', 'Yuki', 'Ravi', 'Clara', 'Noah', 'Ana']
const LAST = ['Chen', 'Reyes', 'Okafor', 'Fischer', 'Marin', 'Patel', 'Whitfield', 'Weber', 'Carvalho', 'Natarajan', 'Hall', 'Ferreira', 'Brooks', 'Haddad', 'Ng', 'Lindqvist', 'Osei', 'Thompson', 'Kaur', 'Delgado', 'Tanaka', 'Menon', 'Moreau', 'Silva', 'Duarte']
const TITLES = ['Head of Operations', 'Procurement Lead', 'Engineering Manager', 'CTO', 'Product Lead', 'Director of IT', 'Clinical Programs', 'Founder', 'Studio Manager', 'VP Engineering', 'Data Platform Lead', 'COO', 'Sustainability Lead', 'Field Operations', 'Head of Digital', 'Risk and Compliance', 'Innovation Lab', 'Editor in Chief', 'Growth Marketing', 'Independent Consultant', 'Advisor', 'Partnerships', 'Brand Director', 'Plant Manager', 'Operations Analyst']
const STATUSES = ['customer', 'active', 'lead', 'active', 'customer', 'lead', 'churned']
const STAGES = [
  ['lead', 10],
  ['qualified', 30],
  ['proposal', 55],
  ['negotiation', 75],
  ['won', 100],
  ['lost', 0],
]
const NOTES = [
  'Walked through the proposal. They want a pilot with two teams before committing.',
  'Intro call went well. Main concern is migration effort from their current tool.',
  'Sent the updated quote with annual billing. Waiting on procurement.',
  'Demoed the reporting module. Asked about SSO and audit logs.',
  'Follow-up scheduled for next week with their engineering lead.',
  'Legal returned redlines on the MSA. Two minor changes.',
  'Champion is moving to a new role. Need a second contact on the account.',
  'Renewal conversation started early. Looking to expand seats.',
  'They compared us with two alternatives and prefer our onboarding.',
  'Budget approved for Q1. Kickoff planned for the second week.',
]

const statements = []
const push = (sql) => statements.push(sql)

for (const work of WORKS_META) {
  const { id: ws, owner, teammate } = work
  // Idempotent: the workspace delete cascades to every child row.
  push(`DELETE FROM memberships WHERE workspace_id = ${q(ws)};`)
  push(`DELETE FROM invitations WHERE workspace_id = ${q(ws)};`)
  push(`DELETE FROM workspaces WHERE id = ${q(ws)};`)
  push(`DELETE FROM users WHERE id IN (${q(owner.id)}, ${q(teammate.id)});`)

  const seededAt = now - 30 * DAY
  push(
    `INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES
      (${q(owner.id)}, ${q(owner.email)}, ${q(owner.name)}, NULL, 'active', ${seededAt}, ${seededAt}),
      (${q(teammate.id)}, ${q(teammate.email)}, ${q(teammate.name)}, NULL, 'active', ${seededAt}, ${seededAt});`,
  )
  push(
    `INSERT INTO workspaces (id, name, demo_mode, record_visibility, seeded_at, created_at, timezone, onboarded_at, rot_days, checklist_dismissed_at)
     VALUES (${q(ws)}, ${q(work.name)}, 0, 'all', ${seededAt}, ${seededAt}, ${q(work.timezone)}, ${seededAt}, 14, ${now});`,
  )
  push(
    `INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES
      (${q(ws)}, ${q(owner.id)}, 'owner', 'active', ${seededAt}, ${seededAt}),
      (${q(ws)}, ${q(teammate.id)}, 'member', 'active', ${seededAt}, ${seededAt});`,
  )

  // Default pipeline, with the same stage keys the app expects.
  const pipe = `pipe-${ws}`
  push(
    `INSERT INTO pipelines (id, workspace_id, name, is_default, position, created_at, updated_at)
     VALUES (${q(pipe)}, ${q(ws)}, 'Sales', 1, 0, ${seededAt}, ${seededAt});`,
  )
  for (const [key, probability] of STAGES) {
    const label = key.charAt(0).toUpperCase() + key.slice(1)
    push(
      `INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, key, label, probability, position, color)
       VALUES (${q(`ps-${ws}-${key}`)}, ${q(ws)}, ${q(pipe)}, ${q(key)}, ${q(label)}, ${probability}, ${STAGES.findIndex(([k]) => k === key)}, NULL);`,
    )
  }

  const companyIds = work.companies.map((_, index) => `co-${ws}-${index + 1}`)
  work.companies.forEach(([name, domain, industry, size, location], index) => {
    push(
      `INSERT INTO companies (id, workspace_id, name, domain, industry, size, location, hue, custom_data, created_by, updated_by, created_at, updated_at)
       VALUES (${q(companyIds[index])}, ${q(ws)}, ${q(name)}, ${q(domain)}, ${q(industry)}, ${q(size)}, ${q(location)}, ${hue(name)}, '{}', ${q(owner.id)}, ${q(owner.id)}, ${seededAt + index * DAY}, ${now - index * DAY});`,
    )
  })

  const contactIds = []
  for (let i = 0; i < 25; i++) {
    const contactId = `ct-${ws}-${i + 1}`
    contactIds.push(contactId)
    const first = FIRST[i % FIRST.length]
    const last = LAST[i % LAST.length]
    const companyIndex = i < 24 ? i % 12 : -1
    const domain = companyIndex >= 0 ? work.companies[companyIndex][1] : 'independent.test'
    const email = `${first.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}.${last.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}@${domain}`
    const lastActivity = now - ((i * 5) % 27) * DAY - (i % 7) * 3_600_000
    push(
      `INSERT INTO contacts (id, workspace_id, company_id, first_name, last_name, email, phone, title, status, hue, last_activity_at, avatar_bytes, created_by, updated_by, created_at, updated_at)
       VALUES (${q(contactId)}, ${q(ws)}, ${companyIndex >= 0 ? q(companyIds[companyIndex]) : 'NULL'}, ${q(first)}, ${q(last)}, ${q(email)}, ${q(`+1 (555) 01${String(i).padStart(2, '0')}-${String(2000 + i * 37).slice(-4)}`)}, ${q(TITLES[i % TITLES.length])}, ${q(STATUSES[i % STATUSES.length])}, ${hue(first + last)}, ${lastActivity}, 0, ${q(owner.id)}, ${q(owner.id)}, ${seededAt + i * DAY}, ${lastActivity});`,
    )
  }

  const dealIds = []
  for (let i = 0; i < 18; i++) {
    const dealId = `dl-${ws}-${i + 1}`
    dealIds.push(dealId)
    const [stage] = STAGES[i % STAGES.length]
    const value = 4800 + i * 3750
    const closeOffset = stage === 'won' || stage === 'lost' ? -(6 + i * 3) : 8 + i * 4
    const nextStepAt = stage === 'won' || stage === 'lost' ? 'NULL' : now + (i % 9) * DAY
    push(
      `INSERT INTO deals (id, workspace_id, pipeline_id, title, company_id, contact_id, value, stage, position, close_date, next_step, next_step_at, custom_data, created_by, updated_by, created_at, updated_at)
       VALUES (${q(dealId)}, ${q(ws)}, ${q(pipe)}, ${q(work.dealTitles[i])}, ${q(companyIds[i % 12])}, ${q(contactIds[i % 25])}, ${value}, ${q(stage)}, ${i}, ${q(date(closeOffset))}, ${q(stage === 'won' || stage === 'lost' ? null : 'Confirm next conversation')}, ${nextStepAt}, '{}', ${q(owner.id)}, ${q(owner.id)}, ${seededAt + i * DAY}, ${now - (i % 6) * DAY});`,
    )
  }

  // Won deals in earlier months make the revenue chart tell a story.
  const historic = [14000, 8200, 26000, 5400, 31000, 44000, 19000, 12500]
  historic.forEach((value, i) => {
    push(
      `INSERT INTO deals (id, workspace_id, pipeline_id, title, company_id, contact_id, value, stage, position, close_date, custom_data, created_by, updated_by, created_at, updated_at)
       VALUES (${q(`dl-${ws}-h${i + 1}`)}, ${q(ws)}, ${q(pipe)}, ${q(`${work.dealTitles[(i * 3) % 18]} — phase ${i + 1}`)}, ${q(companyIds[i % 12])}, ${q(contactIds[i * 2])}, ${value}, 'won', ${100 + i}, ${q(date(-(35 + i * 18)))}, '{}', ${q(owner.id)}, ${q(owner.id)}, ${now - (60 + i * 18) * DAY}, ${now - (35 + i * 18) * DAY});`,
    )
  })

  for (let i = 0; i < 14; i++) {
    const due = i < 4 ? now + i * 4 * 3_600_000 : now + (i - 3) * DAY + 9 * 3_600_000
    push(
      `INSERT INTO tasks (id, workspace_id, title, due_at, done_at, contact_id, deal_id, created_by, updated_by, created_at)
       VALUES (${q(`tk-${ws}-${i + 1}`)}, ${q(ws)}, ${q(work.taskTitles[i])}, ${due}, ${i === 9 || i === 11 ? now - DAY : 'NULL'}, ${q(contactIds[(i * 3) % 25])}, ${i % 2 === 0 ? q(dealIds[i % 18]) : 'NULL'}, ${q(owner.id)}, ${q(owner.id)}, ${now - i * DAY});`,
    )
  }

  const kinds = ['note', 'call', 'email', 'meeting']
  for (let i = 0; i < 40; i++) {
    const contactIndex = (i * 5) % 25
    push(
      `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
       VALUES (${q(`ac-${ws}-${i + 1}`)}, ${q(ws)}, ${q(kinds[i % 4])}, ${q(NOTES[i % NOTES.length])}, ${q(contactIds[contactIndex])}, ${i % 3 === 0 ? q(dealIds[(i * 7) % 18]) : 'NULL'}, ${q(companyIds[contactIndex % 12])}, ${q(i % 5 === 0 ? teammate.id : owner.id)}, ${now - i * 0.8 * DAY - (i % 7) * 3_600_000});`,
    )
  }

  const files = [
    ['proposal.pdf', 'application/pdf', 482_000],
    ['security-questionnaire.pdf', 'application/pdf', 210_400],
    ['pricing-2026.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 74_200],
    ['msa-redlines.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 129_800],
    ['implementation-plan.pdf', 'application/pdf', 364_500],
    ['onboarding-checklist.txt', 'text/plain', 8_400],
  ]
  files.forEach(([name, mime, size], i) => {
    push(
      `INSERT INTO files (id, workspace_id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at)
       VALUES (${q(`fl-${ws}-${i + 1}`)}, ${q(ws)}, ${q(`seed/${ws}/${name}`)}, ${q(name)}, ${size}, ${q(mime)}, ${q(contactIds[i])}, ${q(dealIds[i])}, ${q(companyIds[i])}, ${q(owner.id)}, ${now - (i + 1) * DAY});`,
    )
  })

  // Two cadences, each with a template and two steps.
  const sequenceNames = work.sequences
  sequenceNames.forEach((sequenceName, s) => {
    const templateId = `et-${ws}-${s + 1}`
    const sequenceId = `sq-${ws}-${s + 1}`
    push(
      `INSERT INTO email_templates (id, workspace_id, name, subject, body, created_by, created_at, updated_at)
       VALUES (${q(templateId)}, ${q(ws)}, ${q(`${sequenceName} · intro`)}, ${q('Quick question, {{first_name}}')}, ${q(`Hi {{first_name}},\n\nThanks for taking the time last week. I put together the short version of what we discussed — worth ten minutes?\n\n— ${owner.name}`)}, ${q(owner.id)}, ${seededAt}, ${seededAt});`,
    )
    push(
      `INSERT INTO sequences (id, workspace_id, name, active, created_at, updated_at)
       VALUES (${q(sequenceId)}, ${q(ws)}, ${q(sequenceName)}, 1, ${seededAt}, ${seededAt});`,
    )
    push(
      `INSERT INTO sequence_steps (id, sequence_id, workspace_id, position, delay_days, template_id, create_task) VALUES
        (${q(`ss-${ws}-${s}-1`)}, ${q(sequenceId)}, ${q(ws)}, 0, 0, ${q(templateId)}, 0),
        (${q(`ss-${ws}-${s}-2`)}, ${q(sequenceId)}, ${q(ws)}, 1, 3, NULL, 1);`,
    )
  })

  const goals = [
    ['month', 'revenue', 180_000],
    ['month', 'deals_won', 6],
    ['quarter', 'revenue', 520_000],
    ['quarter', 'deals_won', 18],
  ]
  goals.forEach(([period, metric, target], i) => {
    push(
      `INSERT INTO goals (id, workspace_id, period, metric, target, user_id, created_at, updated_at)
       VALUES (${q(`gl-${ws}-${i + 1}`)}, ${q(ws)}, ${q(period)}, ${q(metric)}, ${target}, NULL, ${seededAt}, ${seededAt});`,
    )
  })

  const fields = [
    ['company', 'region', 'Region', 'select', '["EMEA","AMER","APAC"]'],
    ['deal', 'renewal_date', 'Renewal date', 'date', '[]'],
    ['contact', 'preferred_channel', 'Preferred channel', 'select', '["Email","Phone","Video"]'],
  ]
  fields.forEach(([entity, key, label, type, options], i) => {
    push(
      `INSERT INTO custom_fields (id, workspace_id, entity_type, key, label, type, options, required, position, created_at)
       VALUES (${q(`cf-${ws}-${i + 1}`)}, ${q(ws)}, ${q(entity)}, ${q(key)}, ${q(label)}, ${q(type)}, ${q(options)}, 0, ${i}, ${seededAt});`,
    )
  })
}

const sql = statements.join('\n')
const scratch = mkdtempSync(join(tmpdir(), 'crm-seed-'))
const file = join(scratch, 'seed.sql')
writeFileSync(file, sql)

try {
  execFileSync(process.execPath, [join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'd1', 'execute', 'crm', remote ? '--remote' : '--local', `--file=${file}`, '--yes'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`
Seeded ${WORKS_META.length} demo workspaces (${statements.length} statements).

  Acme Robotics     ws-acme-robotics     owner: demo1@example.com
  Northwind Studio  ws-northwind-studio  owner: demo2@example.com

Each workspace has 25 contacts, 12 companies, 26 deals (18 open across every
stage plus 8 historic wins), 14 tasks, 40 activities, 6 files, 2 cadences with
templates, 4 goals and 3 custom fields.

Sign-in still goes through Firebase: add demo1@example.com and
demo2@example.com as users in your Firebase project (or the Auth emulator, with
any password you like) and the app will resolve each to its workspace. The
public, read-only preview needs no account: http://localhost:5173/demo

Attachment rows are metadata only — local R2 objects are not written here.
`)
