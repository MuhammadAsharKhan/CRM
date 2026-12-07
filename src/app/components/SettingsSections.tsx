import { Code, Eye, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import type { CustomFieldEntity, CustomFieldType, EmailTemplate, LeadForm, PipelineStage, Sequence } from '../../shared/types'
import {
  api,
  useApiMutation,
  useCustomFields,
  useEmailTemplates,
  useLeadFormSubmissions,
  useLeadForms,
  useMe,
  usePipelines,
  useSequences,
} from '../lib/api'
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, Textarea, useToast } from './ui'

/**
 * The settings sections for the depth features: custom fields, pipelines and
 * web-to-lead forms. Each one is a list plus a small create form; nothing needs
 * a separate page.
 */

const TYPE_LABEL: Record<CustomFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  select: 'Select',
  multiselect: 'Multi-select',
  boolean: 'Yes / no',
}

const ENTITY_LABEL: Record<CustomFieldEntity, string> = { contact: 'Contacts', company: 'Companies', deal: 'Deals' }

export function CustomFieldsSettings() {
  const toast = useToast()
  const [entity, setEntity] = useState<CustomFieldEntity>('contact')
  const { data, isLoading } = useCustomFields(entity)
  const [label, setLabel] = useState('')
  const [type, setType] = useState<CustomFieldType>('text')
  const [options, setOptions] = useState('')
  const [required, setRequired] = useState(false)

  const create = useApiMutation(
    () =>
      api('/custom-fields', {
        method: 'POST',
        json: {
          entityType: entity,
          label,
          type,
          required,
          options: ['select', 'multiselect'].includes(type) ? options.split(',').map((option) => option.trim()).filter(Boolean) : [],
        },
      }),
    ['custom-fields', entity],
    {
      onSuccess: () => {
        setLabel('')
        setOptions('')
        setRequired(false)
        toast('Field added')
      },
    },
  )
  const remove = useApiMutation((id: string) => api(`/custom-fields/${id}`, { method: 'DELETE' }), ['custom-fields', entity], {
    onSuccess: () => toast('Field removed'),
  })

  const fields = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Custom fields</h2>
      <p className="mt-1 text-[12.5px] text-muted">Extra fields on top of the built-in ones. They appear on every form and detail page.</p>

      <div className="mt-3 flex gap-1 rounded-control border border-line-strong bg-surface p-0.5">
        {(Object.keys(ENTITY_LABEL) as CustomFieldEntity[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setEntity(key)}
            className={`h-8 flex-1 rounded-[8px] text-[12.5px] font-medium transition-colors ${
              entity === key ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg'
            }`}
          >
            {ENTITY_LABEL[key]}
          </button>
        ))}
      </div>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {fields.map((field) => (
          <div key={field.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{field.label}</span>
              <span className="block truncate text-[12px] text-faint">
                {TYPE_LABEL[field.type]} · key {field.key}
                {field.options.length ? ` · ${field.options.join(', ')}` : ''}
              </span>
            </span>
            {field.required && <Badge tone="neutral">Required</Badge>}
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${field.label}`} onClick={() => remove.mutate(field.id)}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {!isLoading && fields.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No custom fields for {ENTITY_LABEL[entity].toLowerCase()} yet.</p>}
      </div>

      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault()
          if (label.trim()) create.mutate(undefined)
        }}
      >
        <Field label="Field name" className="flex-1">
          <Input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Renewal date" maxLength={60} />
        </Field>
        <Field label="Type" className="w-[140px]">
          <Select value={type} onChange={(event) => setType(event.target.value as CustomFieldType)}>
            {(Object.keys(TYPE_LABEL) as CustomFieldType[]).map((key) => (
              <option key={key} value={key}>
                {TYPE_LABEL[key]}
              </option>
            ))}
          </Select>
        </Field>
        {['select', 'multiselect'].includes(type) && (
          <Field label="Options" className="flex-1">
            <Input value={options} onChange={(event) => setOptions(event.target.value)} placeholder="Gold, Silver, Bronze" />
          </Field>
        )}
        <label className="flex h-10 items-center gap-2 text-[12.5px] text-muted">
          <input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} />
          Required
        </label>
        <Button variant="primary" type="submit" loading={create.isPending} disabled={!label.trim()}>
          Add
        </Button>
      </form>
      {create.error && <p className="mt-2 text-[12.5px] text-danger">{create.error.message}</p>}
    </section>
  )
}

export function PipelinesSettings() {
  const toast = useToast()
  const { data, isLoading } = usePipelines()
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<{ id: string; stages: PipelineStage[] } | null>(null)

  const create = useApiMutation(() => api('/pipelines', { method: 'POST', json: { name } }), ['pipelines'], {
    onSuccess: () => {
      setName('')
      toast('Pipeline created')
    },
  })
  const makeDefault = useApiMutation((id: string) => api(`/pipelines/${id}`, { method: 'PATCH', json: { isDefault: true } }), ['pipelines'], {
    onSuccess: () => toast('Default pipeline changed'),
  })
  const remove = useApiMutation((id: string) => api(`/pipelines/${id}`, { method: 'DELETE' }), ['pipelines'], {
    onSuccess: () => toast('Pipeline deleted'),
  })
  const saveStages = useApiMutation(
    (input: { id: string; stages: PipelineStage[] }) => api(`/pipelines/${input.id}/stages`, { method: 'PUT', json: { stages: input.stages } }),
    ['pipelines'],
    {
      onSuccess: () => {
        setEditing(null)
        toast('Stages saved')
      },
    },
  )

  const pipelines = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Pipelines</h2>
      <p className="mt-1 text-[12.5px] text-muted">Each pipeline has its own stages and probabilities; deals belong to one pipeline.</p>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {pipelines.map((pipeline) => (
          <div key={pipeline.id} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{pipeline.name}</span>
              {pipeline.isDefault && <Badge tone="info">Default</Badge>}
              <span className="text-[12px] tabular-nums text-faint">
                {pipeline.stages.length} stages · weighted {Math.round(pipeline.forecast.weightedValue).toLocaleString()}
              </span>
              {!pipeline.isDefault && (
                <>
                  <Button size="sm" onClick={() => makeDefault.mutate(pipeline.id)}>
                    Make default
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Delete ${pipeline.name}`} onClick={() => remove.mutate(pipeline.id)}>
                    <Trash2 />
                  </Button>
                </>
              )}
              <Button size="sm" onClick={() => setEditing({ id: pipeline.id, stages: pipeline.stages })}>
                Stages
              </Button>
            </div>
            <p className="mt-1 truncate text-[12px] text-faint">{pipeline.stages.map((stage) => `${stage.label} ${stage.probability}%`).join(' · ')}</p>
          </div>
        ))}
        {!isLoading && pipelines.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No pipelines yet.</p>}
      </div>

      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim()) create.mutate(undefined)
        }}
      >
        <Field label="New pipeline" className="flex-1">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Enterprise" maxLength={60} />
        </Field>
        <Button variant="primary" type="submit" loading={create.isPending} disabled={!name.trim()}>
          Create
        </Button>
      </form>
      {create.error && <p className="mt-2 text-[12.5px] text-danger">{create.error.message}</p>}
      {remove.error && <p className="mt-2 text-[12.5px] text-danger">{remove.error.message}</p>}

      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="Pipeline stages"
        width={520}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={saveStages.isPending}
              onClick={() => editing && saveStages.mutate({ id: editing.id, stages: editing.stages })}
            >
              Save stages
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          {editing?.stages.map((stage, index) => (
            <div key={stage.id} className="flex items-center gap-2">
              <Input
                value={stage.label}
                aria-label={`Stage ${index + 1} name`}
                onChange={(event) =>
                  setEditing({
                    ...editing,
                    stages: editing.stages.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)),
                  })
                }
              />
              <Input
                type="number"
                min={0}
                max={100}
                value={stage.probability}
                aria-label={`Stage ${index + 1} probability`}
                className="w-[110px]"
                onChange={(event) =>
                  setEditing({
                    ...editing,
                    stages: editing.stages.map((item, i) => (i === index ? { ...item, probability: Number(event.target.value) } : item)),
                  })
                }
              />
              <span className="text-[12px] text-faint">%</span>
            </div>
          ))}
          {editing && editing.stages.length > 2 && (
            <Button
              size="sm"
              onClick={() => setEditing({ ...editing, stages: editing.stages.slice(0, -1) })}
              className="w-fit"
            >
              Remove last stage
            </Button>
          )}
          {saveStages.error && <p className="text-[12.5px] text-danger">{saveStages.error.message}</p>}
        </div>
      </Dialog>
    </section>
  )
}

export function LeadFormsSettings() {
  const toast = useToast()
  const { data, isLoading } = useLeadForms()
  const [name, setName] = useState('')
  const [createDeal, setCreateDeal] = useState(false)
  const [viewing, setViewing] = useState<LeadForm | null>(null)
  const [snippet, setSnippet] = useState<LeadForm | null>(null)

  const create = useApiMutation(
    () => api('/lead-forms', { method: 'POST', json: { name, createDeal } }),
    ['lead-forms'],
    {
      onSuccess: () => {
        setName('')
        setCreateDeal(false)
        toast('Form created')
      },
    },
  )
  const toggle = useApiMutation(
    (form: LeadForm) => api(`/lead-forms/${form.id}`, { method: 'PATCH', json: { active: !form.active } }),
    ['lead-forms'],
  )
  const remove = useApiMutation((id: string) => api(`/lead-forms/${id}`, { method: 'DELETE' }), ['lead-forms'], {
    onSuccess: () => toast('Form deleted'),
  })
  const submissions = useLeadFormSubmissions(viewing?.id ?? null)

  const forms = data?.items ?? []
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const embed = snippet
    ? `<!-- Trellis lead form: ${snippet.name} -->\n<div id="trellis-form-${snippet.slug}"></div>\n<script>\n  (function () {\n    var frame = document.createElement('iframe');\n    frame.src = ${JSON.stringify(`${origin}/f/${snippet.slug}`)};\n    frame.title = ${JSON.stringify(snippet.name)};\n    frame.style.cssText = 'width:100%;max-width:460px;height:560px;border:0';\n    document.getElementById('trellis-form-${snippet.slug}').appendChild(frame);\n  })();\n</script>`
    : ''

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Web-to-lead forms</h2>
      <p className="mt-1 text-[12.5px] text-muted">
        A public form at <code className="font-mono text-[12px]">/f/&lt;slug&gt;</code> that creates a contact (and optionally a deal) in this
        workspace.
      </p>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {forms.map((form) => (
          <div key={form.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{form.name}</span>
              <a href={`/f/${form.slug}`} target="_blank" rel="noreferrer" className="block truncate text-[12px] text-accent hover:underline">
                /f/{form.slug}
              </a>
            </span>
            <Badge tone={form.active ? 'success' : 'neutral'}>{form.active ? 'Live' : 'Off'}</Badge>
            <span className="text-[12px] tabular-nums text-faint">{form.submissions ?? 0} submissions</span>
            <Button size="icon-sm" variant="ghost" aria-label="Embed code" onClick={() => setSnippet(form)}>
              <Code />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="View submissions" onClick={() => setViewing(form)}>
              <Eye />
            </Button>
            <Button size="sm" onClick={() => toggle.mutate(form)}>
              {form.active ? 'Turn off' : 'Turn on'}
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${form.name}`} onClick={() => remove.mutate(form.id)}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {!isLoading && forms.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No forms yet.</p>}
      </div>

      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim()) create.mutate(undefined)
        }}
      >
        <Field label="New form" className="min-w-[200px] flex-1">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Contact us" maxLength={80} />
        </Field>
        <label className="flex h-10 items-center gap-2 text-[12.5px] text-muted">
          <input type="checkbox" checked={createDeal} onChange={(event) => setCreateDeal(event.target.checked)} />
          Open a deal for each lead
        </label>
        <Button variant="primary" type="submit" loading={create.isPending} disabled={!name.trim()}>
          <Plus />
          Create
        </Button>
      </form>
      {create.error && <p className="mt-2 text-[12.5px] text-danger">{create.error.message}</p>}

      <Dialog open={Boolean(viewing)} onClose={() => setViewing(null)} title={`Submissions — ${viewing?.name ?? ''}`} width={620}>
        {viewing && viewing.submissions === 0 && <p className="text-[13px] text-muted">No submissions yet.</p>}
        <ul className="flex flex-col gap-2">
          {(submissions.data?.items ?? []).map((submission) => (
            <li key={submission.id} className="rounded-control border border-line px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{submission.contactName ?? 'Unknown contact'}</span>
                <span className="text-[12px] tabular-nums text-faint">{new Date(submission.createdAt).toLocaleString()}</span>
              </div>
              <p className="mt-1 truncate text-[12px] text-muted">
                {Object.entries(submission.payload)
                  .map(([key, value]) => `${key}: ${value}`)
                  .join(' · ')}
              </p>
            </li>
          ))}
        </ul>
      </Dialog>

      <Dialog
        open={Boolean(snippet)}
        onClose={() => setSnippet(null)}
        title="Embed this form"
        width={620}
        footer={
          <>
            <Button onClick={() => setSnippet(null)}>Close</Button>
            <Button
              variant="primary"
              onClick={() => {
                void navigator.clipboard.writeText(embed)
                toast('Embed code copied')
              }}
            >
              Copy
            </Button>
          </>
        }
      >
        <pre className="max-h-[320px] overflow-auto rounded-control border border-line bg-bg p-3 text-[11.5px] leading-relaxed">
          {embed}
        </pre>
        <p className="mt-2 text-[12.5px] text-muted">Paste this where the form should appear. It loads in an iframe, so your page styles stay untouched.</p>
      </Dialog>
    </section>
  )
}

/** Email templates: a list plus one dialog that creates or edits. */
export function EmailTemplatesSettings() {
  const toast = useToast()
  const { data, isLoading } = useEmailTemplates()
  const [editing, setEditing] = useState<EmailTemplate | 'new' | null>(null)
  const [draft, setDraft] = useState({ name: '', subject: '', body: '' })

  const save = useApiMutation(
    () =>
      editing === 'new'
        ? api('/email-templates', { method: 'POST', json: draft })
        : api(`/email-templates/${(editing as EmailTemplate).id}`, { method: 'PATCH', json: draft }),
    ['email-templates'],
    {
      onSuccess: () => {
        setEditing(null)
        toast('Template saved')
      },
    },
  )
  const remove = useApiMutation((id: string) => api(`/email-templates/${id}`, { method: 'DELETE' }), ['email-templates'], {
    onSuccess: () => toast('Template deleted'),
  })

  function open(template?: EmailTemplate) {
    setDraft(template ? { name: template.name, subject: template.subject, body: template.body } : { name: '', subject: '', body: '' })
    setEditing(template ?? 'new')
  }

  const templates = data?.items ?? []

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Email templates</h2>
      <p className="mt-1 text-[12.5px] text-muted">
        Merge tags: <code className="font-mono text-[12px]">{'{{first_name}} {{last_name}} {{company}} {{deal_title}} {{deal_value}} {{owner_name}} {{my_name}}'}</code>
      </p>

      <div className="mt-3 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {templates.map((template) => (
          <div key={template.id} className="flex items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{template.name}</span>
              <span className="block truncate text-[12px] text-muted">{template.subject}</span>
            </span>
            <Button size="sm" onClick={() => open(template)}>
              Edit
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${template.name}`} onClick={() => remove.mutate(template.id)}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {!isLoading && templates.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No templates yet.</p>}
      </div>

      <Button className="mt-3" onClick={() => open()}>
        <Plus />
        New template
      </Button>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New template' : 'Edit template'}
        width={560}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)} disabled={!draft.name.trim() || !draft.subject.trim() || !draft.body.trim()}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Name">
            <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} maxLength={80} placeholder="Intro email" />
          </Field>
          <Field label="Subject">
            <Input value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} maxLength={200} placeholder="Hi {{first_name}}" />
          </Field>
          <Field label="Body">
            <Textarea value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} rows={7} placeholder={'Hello {{first_name}},\n\nI wanted to follow up about {{deal_title}}.'} />
          </Field>
          {save.error && <p className="text-[12.5px] text-danger">{save.error.message}</p>}
        </div>
      </Dialog>
    </section>
  )
}

type DraftStep = { delayDays: number; templateId: string; createTask: boolean }

const emptyStep: DraftStep = { delayDays: 0, templateId: '', createTask: true }

/** Cadences plus the deal-rotting threshold they share a cron window with. */
export function SequencesSettings() {
  const toast = useToast()
  const { data: me } = useMe()
  const { data, isLoading } = useSequences()
  const { data: templates } = useEmailTemplates()
  const [name, setName] = useState('')
  const [steps, setSteps] = useState<DraftStep[]>([{ ...emptyStep }])
  const [rotDays, setRotDays] = useState('')

  const saveRot = useApiMutation(
    (days: number) => api('/workspace/automation', { method: 'PATCH', json: { rotDays: days } }),
    ['me', 'deals-list', 'deals-board'],
    { onSuccess: () => toast('Rotting threshold saved') },
  )
  const create = useApiMutation(
    () =>
      api('/sequences', {
        method: 'POST',
        json: { name, steps: steps.map((step) => ({ delayDays: step.delayDays, templateId: step.templateId || null, createTask: step.createTask })) },
      }),
    ['sequences'],
    {
      onSuccess: () => {
        setName('')
        setSteps([{ ...emptyStep }])
        toast('Cadence created')
      },
    },
  )
  const toggle = useApiMutation((sequence: Sequence) => api(`/sequences/${sequence.id}`, { method: 'PATCH', json: { active: !sequence.active } }), ['sequences'])
  const remove = useApiMutation((id: string) => api(`/sequences/${id}`, { method: 'DELETE' }), ['sequences'], {
    onSuccess: () => toast('Cadence deleted'),
  })

  const list = data?.items ?? []
  const templateList = templates?.items ?? []
  const rotValue = rotDays || String(me?.workspace.rotDays ?? 14)

  return (
    <section className="mt-10">
      <h2 className="text-[14px] font-semibold">Cadences</h2>
      <p className="mt-1 text-[12.5px] text-muted">
        Steps run every 15 minutes once due. A reply from the contact or a closed deal stops the cadence.
      </p>

      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          saveRot.mutate(Number(rotValue))
        }}
      >
        <Field label="Flag a deal as rotting after" className="w-[240px]">
          <Input type="number" min={1} max={365} value={rotValue} onChange={(event) => setRotDays(event.target.value)} />
        </Field>
        <span className="pb-2.5 text-[12.5px] text-muted">days without activity</span>
        <Button type="submit" loading={saveRot.isPending}>
          Save
        </Button>
      </form>

      <div className="mt-4 divide-y divide-line rounded-card border border-line">
        {isLoading && <Skeleton className="m-3 h-10" />}
        {list.map((sequence) => (
          <div key={sequence.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{sequence.name}</span>
              <span className="block truncate text-[12px] text-muted">
                {sequence.steps.map((step) => (step.createTask ? 'task' : step.templateName ?? 'template')).join(' → ')}
              </span>
            </span>
            <Badge tone={sequence.active ? 'success' : 'neutral'}>{sequence.active ? 'Active' : 'Paused'}</Badge>
            <span className="text-[12px] tabular-nums text-faint">{sequence.activeCount ?? 0} enrolled</span>
            <Button size="sm" onClick={() => toggle.mutate(sequence)}>
              {sequence.active ? 'Pause' : 'Resume'}
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${sequence.name}`} onClick={() => remove.mutate(sequence.id)}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {!isLoading && list.length === 0 && <p className="px-4 py-4 text-[12.5px] text-faint">No cadences yet.</p>}
      </div>

      <form
        className="mt-3 rounded-card border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim()) create.mutate(undefined)
        }}
      >
        <Field label="New cadence">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="New lead follow-up" maxLength={80} />
        </Field>
        <div className="mt-3 flex flex-col gap-2">
          {steps.map((step, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              <span className="w-12 text-[12px] text-faint">Step {index + 1}</span>
              <Input
                type="number"
                min={0}
                max={365}
                value={step.delayDays}
                aria-label={`Step ${index + 1} delay in days`}
                className="w-[84px]"
                onChange={(event) => setSteps(steps.map((item, i) => (i === index ? { ...item, delayDays: Number(event.target.value) } : item)))}
              />
              <span className="text-[12px] text-faint">days, then</span>
              <Select
                value={step.createTask ? 'task' : step.templateId}
                aria-label={`Step ${index + 1} action`}
                className="w-[220px]"
                onChange={(event) =>
                  setSteps(
                    steps.map((item, i) =>
                      i === index
                        ? event.target.value === 'task'
                          ? { ...item, createTask: true, templateId: '' }
                          : { ...item, createTask: false, templateId: event.target.value }
                        : item,
                    ),
                  )
                }
              >
                <option value="task">Create a task</option>
                {templateList.map((template) => (
                  <option key={template.id} value={template.id}>
                    Send {template.name}
                  </option>
                ))}
              </Select>
              {steps.length > 1 && (
                <Button size="icon-sm" variant="ghost" aria-label="Remove step" onClick={() => setSteps(steps.filter((_, i) => i !== index))}>
                  <Trash2 />
                </Button>
              )}
            </div>
          ))}
        </div>
        {steps.length < 10 && (
          <Button size="sm" className="mt-2" onClick={() => setSteps([...steps, { ...emptyStep }])}>
            <Plus />
            Add step
          </Button>
        )}
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" type="submit" loading={create.isPending} disabled={!name.trim()}>
            Create cadence
          </Button>
          {create.error && <p className="text-[12.5px] text-danger">{create.error.message}</p>}
        </div>
      </form>
    </section>
  )
}
