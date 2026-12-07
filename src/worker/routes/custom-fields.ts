import { Hono } from 'hono'

import { privateJson } from '../auth'
import { customFieldDefinitions } from '../custom-fields'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import { CUSTOM_FIELD_ENTITIES, type CustomFieldEntity } from '../../shared/custom'
import { parseCustomField } from '../../shared/schemas'

/**
 * Custom field definitions. Reading is open to every member (forms and detail
 * pages need them); changing them is an owner/admin setting.
 */
export const customFields = new Hono<AppContext>()

const isEntity = (value: unknown): value is CustomFieldEntity => CUSTOM_FIELD_ENTITIES.includes(value as never)

customFields.get('/', async (c) => {
  const entity = c.req.query('entity')
  if (entity && !isEntity(entity)) return fail(c, 'validation_error', 'Unknown record type.', 400, { entity: 'Unknown.' })
  const items = await customFieldDefinitions(c.get('db'), c.get('workspace').id, isEntity(entity) ? entity : undefined)
  return privateJson(c, { items })
})

customFields.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseCustomField(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const workspaceId = c.get('workspace').id
  const db = c.get('db')

  const exists = await db
    .prepare(`SELECT 1 AS ok FROM custom_fields WHERE workspace_id = ? AND entity_type = ? AND key = ?`)
    .bind(workspaceId, input.entityType, input.key)
    .first<{ ok: number }>()
  if (exists) {
    return fail(c, 'validation_error', 'A field with that name already exists.', 400, { label: 'Name already used.' })
  }

  const fieldId = id()
  await db
    .prepare(
      `INSERT INTO custom_fields (id, workspace_id, entity_type, key, label, type, options, required, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      fieldId,
      workspaceId,
      input.entityType,
      input.key,
      input.label,
      input.type,
      JSON.stringify(input.options ?? []),
      input.required ? 1 : 0,
      input.position ?? 0,
      now(),
    )
    .run()

  const items = await customFieldDefinitions(db, workspaceId, input.entityType)
  return privateJson(c, { field: items.find((f) => f.id === fieldId) ?? null }, 201)
})

customFields.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const fieldId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseCustomField(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value

  const existing = await db
    .prepare(`SELECT id, entity_type, key, label, type, options, required, position FROM custom_fields WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, fieldId)
    .first<{ id: string; entity_type: CustomFieldEntity; key: string; label: string; type: string; options: string; required: number; position: number }>()
  if (!existing) return fail(c, 'not_found', 'That field does not exist.', 404)

  // Changing the entity type or the key would orphan every value already
  // stored under it, so both stay put; a rename only changes the label.
  const type = input.type ?? existing.type
  const options = input.options ?? JSON.parse(existing.options || '[]')
  if ((type === 'select' || type === 'multiselect') && !options.length) {
    return fail(c, 'validation_error', 'Select fields need at least one option.', 400, { options: 'Add an option.' })
  }
  await db
    .prepare(`UPDATE custom_fields SET label = ?, type = ?, options = ?, required = ?, position = ? WHERE workspace_id = ? AND id = ?`)
    .bind(
      input.label ?? existing.label,
      type,
      JSON.stringify(type === 'select' || type === 'multiselect' ? options : []),
      (input.required ?? Number(existing.required) === 1) ? 1 : 0,
      input.position ?? Number(existing.position),
      workspaceId,
      fieldId,
    )
    .run()

  const items = await customFieldDefinitions(db, workspaceId, existing.entity_type)
  return privateJson(c, { field: items.find((f) => f.id === fieldId) ?? null })
})

customFields.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const fieldId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT entity_type, key FROM custom_fields WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, fieldId)
    .first<{ entity_type: CustomFieldEntity; key: string }>()
  if (!existing) return fail(c, 'not_found', 'That field does not exist.', 404)

  const table = { contact: 'contacts', company: 'companies', deal: 'deals' }[existing.entity_type]
  await db.batch([
    db
      .prepare(`UPDATE ${table} SET custom_data = json_remove(custom_data, ?) WHERE workspace_id = ? AND json_extract(custom_data, ?) IS NOT NULL`)
      .bind(`$."${existing.key}"`, workspaceId, `$."${existing.key}"`),
    db.prepare(`DELETE FROM custom_fields WHERE workspace_id = ? AND id = ?`).bind(workspaceId, fieldId),
  ])
  return privateJson(c, { ok: true })
})
