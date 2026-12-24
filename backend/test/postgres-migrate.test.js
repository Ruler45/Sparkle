import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPostgresPool } from '../src/postgres/connection.js'
import { migratePostgres } from '../src/postgres/migrate.js'

test('PostgreSQL connection requires explicit verified TLS configuration', async () => {
  await assert.rejects(createPostgresPool({}), /DATABASE_URL/)
  await assert.rejects(createPostgresPool({ DATABASE_URL: 'postgresql://localhost/db' }), /PG_SSL_CA_FILE/)
  await assert.rejects(createPostgresPool({ DATABASE_URL: 'postgresql://localhost/db?sslmode=disable' }), /Configure TLS/)
  const pool = await createPostgresPool({ DATABASE_URL: 'postgresql://localhost/db', PG_SSL: 'disable' })
  await pool.end()
})

test('PostgreSQL migration applies under a transaction and releases the connection', async () => {
  const calls = []
  let released = false
  const client = {
    async query(sql, params) {
      calls.push({ sql, params })
      if (sql.startsWith('SELECT version')) return { rows: [] }
      return { rows: [] }
    },
    release() { released = true },
  }
  await migratePostgres({ connect: async () => client })
  assert.equal(calls[0].sql, 'BEGIN')
  assert.match(calls[1].sql, /pg_advisory_xact_lock/)
  assert.ok(calls.some(({ sql }) => sql.includes('CREATE TABLE production_video_takes')))
  assert.ok(calls.some(({sql})=>sql.includes('ADD CONSTRAINT users_role_check') && sql.includes('researcher')))
  assert.ok(calls.some(({params})=>params?.[0]===23))
  assert.equal(calls.at(-1).sql, 'COMMIT')
  assert.equal(released, true)
})

test('PostgreSQL migration rolls back if a schema statement fails', async () => {
  const calls = []
  let released = false
  const client = {
    async query(sql) {
      calls.push(sql)
      if (sql.startsWith('SELECT version')) return { rows: [] }
      if (sql.includes('CREATE TABLE production_video_takes')) throw new Error('Schema error')
      return { rows: [] }
    },
    release() { released = true },
  }
  await assert.rejects(migratePostgres({ connect: async () => client }), /Schema error/)
  assert.equal(calls.at(-1), 'ROLLBACK')
  assert.equal(released, true)
})
