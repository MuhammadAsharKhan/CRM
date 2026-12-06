import {
  parseCustomData,
  parseOptions,
  validateCustomData,
  type CustomData,
  type CustomFieldDefinition,
  type CustomFieldEntity,
} from '../shared/custom'

interface DefinitionRow {
  id: string
  entity_type: CustomFieldEntity
  key: string
  label: string
  type: CustomFieldDefinition['type']
  options: string
  required: number
  position: number
}

export interface StoredCustomField extends CustomFieldDefinition {
  id: string
}

function mapDefinition(row: DefinitionRow): StoredCustomField {
  return {
    id: row.id,
    entityType: row.entity_type,
    key: row.key,
    label: row.label,
    type: row.type,
    options: parseOptions(row.options),
    required: Number(row.required) === 1,
    position: Number(row.position),
  }
}

/** The workspace's definitions, optionally for one entity type. */
export async function customFieldDefinitions(
  db: D1Database,
  workspaceId: string,
  entity?: CustomFieldEntity,
): Promise<StoredCustomField[]> {
  const rows = await db
    .prepare(
      `SELECT id, entity_type, key, label, type, options, required, position
       FROM custom_fields WHERE workspace_id = ?${entity ? ' AND entity_type = ?' : ''}
       ORDER BY position ASC, label ASC`,
    )
    .bind(...(entity ? [workspaceId, entity] : [workspaceId]))
    .all<DefinitionRow>()
  return rows.results.map(mapDefinition)
}

/**
 * Validates a record's `customData` against the workspace's definitions and
 * returns the value to store. Unknown keys are refused, so nothing can be
 * written that no field describes.
 */
export async function checkCustomData(
  db: D1Database,
  workspaceId: string,
  entity: CustomFieldEntity,
  raw: unknown,
): Promise<{ ok: true; value: CustomData } | { ok: false; fields: Record<string, string> }> {
  const definitions = await customFieldDefinitions(db, workspaceId, entity)
  const checked = validateCustomData(definitions, entity, raw)
  return checked.ok ? { ok: true, value: checked.value } : { ok: false, fields: checked.fields }
}

/** Merges new values over what a record already has (a PATCH keeps the rest). */
export function mergeCustomData(existing: unknown, next: CustomData): CustomData {
  return { ...parseCustomData(existing), ...next }
}

/**
 * SQL predicate for a custom-field list filter. Only keys the workspace has
 * defined are accepted, so the JSON path can never be client-shaped.
 */
export function customFilterSql(definitions: StoredCustomField[], entity: CustomFieldEntity, query: URLSearchParams, alias: string) {
  const predicates: { sql: string; bind: string }[] = []
  for (const definition of definitions) {
    if (definition.entityType !== entity) continue
    const value = query.get(`cf.${definition.key}`)
    if (value === null || value === '') continue
    const path = `'$."${definition.key}"'`
    if (definition.type === 'multiselect') {
      predicates.push({ sql: `CAST(${alias}.custom_data AS TEXT) LIKE ?`, bind: `%"${value.replace(/["%_\\]/g, '')}"%` })
    } else if (definition.type === 'boolean') {
      predicates.push({ sql: `CAST(json_extract(${alias}.custom_data, ${path}) AS TEXT) = ?`, bind: value === 'true' ? '1' : value === 'false' ? '0' : value })
    } else {
      predicates.push({ sql: `CAST(json_extract(${alias}.custom_data, ${path}) AS TEXT) = ?`, bind: value })
    }
  }
  return predicates
}
