import { useId } from 'react'

import { formatCustomValue, type CustomValue } from '../../shared/custom'
import type { CustomField, CustomFieldEntity } from '../../shared/types'
import { useCustomFields } from '../lib/api'
import { Checkbox, Field, Input, Select } from './ui'

/**
 * The dynamic part of the record forms and detail pages: whatever fields the
 * workspace defined for that entity type, rendered from the definition alone.
 */

function FieldControl({
  field,
  value,
  onChange,
}: {
  field: CustomField
  value: CustomValue | undefined
  onChange: (next: CustomValue) => void
}) {
  const id = useId()
  const text = value === null || value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value)

  if (field.type === 'boolean') {
    return (
      <label htmlFor={id} className="flex h-10 items-center gap-2 text-[13.5px]">
        <Checkbox id={id} checked={value === true} onChange={(event) => onChange(event.currentTarget.checked)} />
        {field.label}
        {field.required && <span className="text-danger">*</span>}
      </label>
    )
  }

  if (field.type === 'select') {
    return (
      <Field label={`${field.label}${field.required ? ' *' : ''}`}>
        <Select id={id} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)}>
          <option value="">—</option>
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
      </Field>
    )
  }

  if (field.type === 'multiselect') {
    const list = Array.isArray(value) ? value : []
    return (
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-[13px] font-medium">
          {field.label}
          {field.required && <span className="text-danger"> *</span>}
        </legend>
        <div className="flex flex-wrap gap-2">
          {field.options.map((option) => {
            const checked = list.includes(option)
            return (
              <label
                key={option}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border px-2.5 text-[12.5px] ${
                  checked ? 'border-fg bg-surface-2 text-fg' : 'border-line-strong text-muted'
                }`}
              >
                <Checkbox
                  checked={checked}
                  onChange={() => onChange(checked ? list.filter((item) => item !== option) : [...list, option])}
                />
                {option}
              </label>
            )
          })}
        </div>
      </fieldset>
    )
  }

  return (
    <Field label={`${field.label}${field.required ? ' *' : ''}`}>
      <Input
        id={id}
        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  )
}

export function CustomFieldInputs({
  entity,
  values,
  onChange,
}: {
  entity: CustomFieldEntity
  values: Record<string, CustomValue>
  onChange: (next: Record<string, CustomValue>) => void
}) {
  const { data } = useCustomFields(entity)
  const fields = data?.items ?? []
  if (!fields.length) return null

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <p className="text-[12px] font-medium uppercase tracking-[0.06em] text-faint">Custom fields</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <div key={field.id} className={field.type === 'multiselect' ? 'sm:col-span-2' : undefined}>
            <FieldControl
              field={field}
              value={values[field.key]}
              onChange={(next) => onChange({ ...values, [field.key]: next })}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Read-only rendering for detail pages. */
export function CustomFieldValues({
  definitions,
  data,
}: {
  definitions: CustomField[] | undefined
  data: Record<string, CustomValue> | undefined
}) {
  const filled = (definitions ?? []).filter((field) => {
    const value = data?.[field.key]
    return value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)
  })
  if (!filled.length) return null

  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
      {filled.map((field) => (
        <div key={field.id} className="min-w-0">
          <dt className="truncate text-[11.5px] font-medium uppercase tracking-[0.05em] text-faint">{field.label}</dt>
          <dd className="truncate text-[13.5px] text-fg">{formatCustomValue(data?.[field.key] ?? null)}</dd>
        </div>
      ))}
    </dl>
  )
}
