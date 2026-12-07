// CSV import and export: preview, mapping, a 100-row round trip, rejection of a
// bad file, and an export that only ever contains the caller's workspace.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { textBytes, userFixture } from './support.mjs'

const csvFor = (count) => {
  const rows = ['First name,Last name,Email,Phone,Title,Company,Status']
  for (let i = 0; i < count; i++) {
    rows.push(`Person${i},Load,p${i}@example.test,+1 555 010${String(i).padStart(2, '0')},Engineer,Northwind,active`)
  }
  return rows.join('\r\n')
}

describe('csv import and export', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  test('preview reads the header, guesses the mapping and shows ten rows', async () => {
    const before = (await h.request('/contacts')).body.total
    const preview = await h.upload('/import/contacts', {
      bytes: textBytes(csvFor(100)),
      name: 'contacts.csv',
      type: 'text/csv',
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.total, 100)
    assert.equal(preview.body.rows.length, 10)
    assert.equal(preview.body.mapping['First name'], 'firstName')
    assert.equal(preview.body.mapping.Email, 'email')
    assert.ok(preview.body.targets.some((target) => target.key === 'status'))

    // A preview writes nothing.
    const contacts = await h.request('/contacts')
    assert.equal(contacts.body.total, before)
  })

  test('commit imports the rows in batches and reports the result', async () => {
    const mapping = JSON.stringify({
      'First name': 'firstName',
      'Last name': 'lastName',
      Email: 'email',
      Phone: 'phone',
      Title: 'title',
      Company: 'companyName',
      Status: 'status',
    })
    const committed = await h.upload('/import/contacts', {
      bytes: textBytes(csvFor(100)),
      name: 'contacts.csv',
      type: 'text/csv',
      fields: { mapping, commit: '1' },
    })
    assert.equal(committed.status, 200)
    assert.equal(committed.body.created, 100)
    assert.equal(committed.body.skipped, 0)
    assert.deepEqual(committed.body.errors, [])

    const listed = await h.request('/contacts?q=p99@example.test')
    assert.equal(listed.body.total, 1)
    assert.equal(listed.body.items[0].firstName, 'Person99')
    assert.equal(listed.body.items[0].status, 'active')
  })

  test('rows that break the schema are skipped with a row number', async () => {
    const csv = ['First name,Email,Status', 'Ok,ok@example.test,lead', 'Bad,not-an-email,lead', 'NoStatus,n@example.test,weird'].join('\n')
    const result = await h.upload('/import/contacts', {
      bytes: textBytes(csv),
      name: 'mixed.csv',
      type: 'text/csv',
      fields: { commit: '1' },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.created, 1)
    assert.equal(result.body.skipped, 2)
    assert.equal(result.body.errors.length, 2)
    assert.equal(result.body.errors[0].row, 3)
  })

  test('a file that is not CSV is rejected', async () => {
    const empty = await h.upload('/import/contacts', { bytes: textBytes(''), name: 'empty.csv', type: 'text/csv' })
    assert.equal(empty.status, 400)
    assert.equal(empty.body.error, 'validation_error')

    const noHeader = await h.upload('/import/contacts', { bytes: textBytes(',,\n1,2,3'), name: 'bad.csv', type: 'text/csv' })
    assert.equal(noHeader.status, 400)
    assert.ok(noHeader.body.message)

    const json = await h.request('/import/contacts', { method: 'POST', json: {} })
    assert.equal(json.status, 400)
  })

  test('export streams the workspace rows and nothing else', async () => {
    h.actAs(other)
    await h.request('/contacts', { method: 'POST', json: { firstName: 'Outsider', lastName: 'Person', email: 'outsider@example.test' } })
    const theirs = await h.request('/export/contacts.csv')
    assert.equal(theirs.status, 200)
    assert.match(theirs.body, /Outsider/)
    assert.ok(!theirs.body.includes('Person99'), 'another workspace’s import is not in this export')

    h.actAs(owner)
    const mine = await h.request('/export/contacts.csv')
    assert.equal(mine.status, 200)
    assert.match(mine.body, /First name,Last name,Email/)
    assert.match(mine.body, /Person99/)
    assert.ok(!mine.body.includes('Outsider'), 'the other workspace’s contact is absent')
  })

  test('an unknown export target is 404', async () => {
    const response = await h.request('/export/invoices.csv')
    assert.equal(response.status, 404)
  })

  test('a viewer cannot import or export', async () => {
    h.setRole('viewer')
    const deniedImport = await h.upload('/import/contacts', { bytes: textBytes(csvFor(1)), name: 'one.csv', type: 'text/csv' })
    assert.equal(deniedImport.status, 403)
    const deniedExport = await h.request('/export/contacts.csv')
    assert.equal(deniedExport.status, 403)
    h.setRole('owner')
  })
})
