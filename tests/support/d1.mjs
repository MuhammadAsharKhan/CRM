// A D1-compatible facade over node:sqlite, so migration and tenancy tests run
// against real SQLite without spawning wrangler. Only the methods the Worker
// uses are implemented: prepare().bind().first()/run()/all(), batch() and exec().
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const normalize = (value) => {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  return value
}

function statement(sqlite, sql) {
  const params = []
  const api = {
    bind(...values) {
      params.splice(0, params.length, ...values.map(normalize))
      return api
    },
    async first(column) {
      const row = sqlite.prepare(sql).get(...params)
      if (!row) return null
      return column ? row[column] : row
    },
    async all() {
      return { results: sqlite.prepare(sql).all(...params) }
    },
    async run() {
      const info = sqlite.prepare(sql).run(...params)
      return { success: true, meta: { changes: Number(info.changes) } }
    },
  }
  return api
}

/** Wraps a DatabaseSync (defaults to an in-memory database) as a D1Database. */
export function d1FromSqlite(file = ':memory:') {
  const sqlite = new DatabaseSync(file)
  return {
    sqlite,
    prepare: (sql) => statement(sqlite, sql),
    async batch(statements) {
      // D1 returns one `{ results }` per statement, and routes read that shape.
      const results = []
      for (const entry of statements) results.push(await entry.all())
      return results
    },
    async exec(sql) {
      sqlite.exec(sql)
      return { count: 0, duration: 0 }
    },
  }
}

/** Applies migrations up to `upTo` (inclusive) to a shim database. */
export function applyMigrations(db, migrationsDir, upTo = Infinity) {
  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
  db.sqlite.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)')
  const applied = []
  for (const file of files) {
    const version = Number(file.slice(0, 4))
    if (version > upTo) continue
    db.sqlite.exec(readFileSync(join(migrationsDir, file), 'utf8'))
    db.sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(version, file, Date.now())
    applied.push(version)
  }
  return applied
}
