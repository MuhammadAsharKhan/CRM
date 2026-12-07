/**
 * Custom fields: the values a workspace defines on top of the built-in records.
 *
 * A definition belongs to one entity type in one workspace; a record's
 * `custom_data` column holds a flat object keyed by definition key. Validation
 * is here (not in the route) so the app can apply the same rules before sending.
 */

export const CUSTOM_FIELD_ENTITIES = ['contact', 'company', 'deal'] as const
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'select', 'multiselect', 'boolean'] as const

export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number]
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number]

export type CustomValue = string | number | boolean | string[] | null
export type CustomData = Record<string, CustomValue>

/** A field definition as stored (options is already parsed). */
export interface CustomFieldDefinition {
  id: string
  entityType: CustomFieldEntity
  key: string
  label: string
  type: CustomFieldType
  options: string[]
  required: boolean
  position: number
}

export type CustomResult<T> = { ok: true; value: T } | { ok: false; fields: Record<string, string> }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Turns a label into a stable key: `Renewal date` → `renewal_date`. */
export function customKeyFor(label: string): string {
  const key = label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return key || 'field'
}

/** Parses the stored `options` column; anything malformed reads as empty. */
export function parseOptions(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string').slice(0, 50)
  if (typeof raw !== 'string' || !raw) return []
  try {
    return parseOptions(JSON.parse(raw))
  } catch {
    return []
  }
}

/** Parses a stored `custom_data` column into an object; never throws. */
export function parseCustomData(raw: unknown): CustomData {
  if (!raw) return {}
  if (typeof raw === 'object') return raw as CustomData
  if (typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as CustomData) : {}
  } catch {
    return {}
  }
}

/** One value against one definition. Absent/empty values are `null`. */
function checkValue(definition: CustomFieldDefinition, raw: unknown): CustomResult<CustomValue> {
  const fail = (message: string): CustomResult<CustomValue> => ({ ok: false, fields: { [definition.key]: message } })
  const empty = raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)
  if (empty) {
    if (definition.required) return fail('Required.')
    return { ok: true, value: null }
  }

  switch (definition.type) {
    case 'text': {
      if (typeof raw !== 'string') return fail('Must be text.')
      const value = raw.trim()
      if (!value) return { ok: true, value: null }
      if (value.length > 500) return fail('Must be 500 characters or fewer.')
      return { ok: true, value }
    }
    case 'number': {
      const value = typeof raw === 'number' ? raw : Number(String(raw).trim())
      if (!Number.isFinite(value)) return fail('Must be a number.')
      return { ok: true, value }
    }
    case 'date': {
      if (typeof raw !== 'string' || !ISO_DATE.test(raw)) return fail('Must be YYYY-MM-DD.')
      return { ok: true, value: raw }
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw }
      if (raw === 'true' || raw === 'false') return { ok: true, value: raw === 'true' }
      return fail('Must be true or false.')
    }
    case 'select': {
      if (typeof raw !== 'string') return fail('Choose one of the options.')
      if (definition.options.length && !definition.options.includes(raw)) return fail('Choose one of the options.')
      return { ok: true, value: raw }
    }
    case 'multiselect': {
      const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',').map((v) => v.trim()) : null
      if (!list) return fail('Choose from the options.')
      const values = [...new Set(list.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))]
      if (definition.options.length && values.some((v) => !definition.options.includes(v))) {
        return fail('Choose from the options.')
      }
      if (values.length > 50) return fail('Choose at most 50 options.')
      return { ok: true, value: values.length ? values : null }
    }
    default:
      return fail('Unknown field type.')
  }
}

/**
 * Validates a whole `customData` object against the workspace's definitions.
 * Unknown keys are rejected, so a client cannot store data no field describes.
 */
export function validateCustomData(
  definitions: CustomFieldDefinition[],
  entity: CustomFieldEntity,
  raw: unknown,
): CustomResult<CustomData> {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const fields: Record<string, string> = {}
  const value: CustomData = {}
  const known = new Map(definitions.filter((d) => d.entityType === entity).map((d) => [d.key, d]))

  for (const key of Object.keys(input)) {
    if (!known.has(key)) fields[key] = 'Unknown custom field.'
  }
  if (Object.keys(fields).length) return { ok: false, fields }

  for (const definition of known.values()) {
    const checked = checkValue(definition, input[definition.key])
    if (!checked.ok) Object.assign(fields, checked.fields)
    else if (checked.value !== null) value[definition.key] = checked.value
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

/** One value as the text a CSV cell (or a detail row) shows. */
export function formatCustomValue(value: CustomValue): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.join('; ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}
