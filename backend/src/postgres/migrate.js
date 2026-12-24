import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createPostgresPool } from './connection.js'

const migrations = [
  { version: 1, file: new URL('./migrations/001_initial.sql', import.meta.url) },
  { version: 2, file: new URL('./migrations/002_handbooks.sql', import.meta.url) },
  { version: 3, file: new URL('./migrations/003_video_take_selection.sql', import.meta.url) },
  { version: 4, file: new URL('./migrations/004_storyboard_table_audit.sql', import.meta.url) },
  { version: 5, file: new URL('./migrations/005_handbooks_catalog.sql', import.meta.url) },
  { version: 6, file: new URL('./migrations/006_project_types.sql', import.meta.url) },
  { version: 7, file: new URL('./migrations/007_independent_uploads.sql', import.meta.url) },
  { version: 8, file: new URL('./migrations/008_project_base_image_model.sql', import.meta.url) },
  { version: 9, file: new URL('./migrations/009_independent_upload_description.sql', import.meta.url) },
  { version: 10, file: new URL('./migrations/010_video_panel_removed_assets.sql', import.meta.url) },
  { version: 11, file: new URL('./migrations/011_billing_system.sql', import.meta.url) },
  { version: 12, file: new URL('./migrations/012_argolink_exact_rates.sql', import.meta.url) },
  { version: 13, file: new URL('./migrations/013_text_token_pricing.sql', import.meta.url) },
  { version: 14, file: new URL('./migrations/014_video_cloudinary_storage.sql', import.meta.url) },
  { version: 15, file: new URL('./migrations/015_p0_workflow_jobs.sql', import.meta.url) },
  { version: 16, file: new URL('./migrations/016_p0_output_contract.sql', import.meta.url) },
  { version: 17, file: new URL('./migrations/017_p1_revisions_and_edits.sql', import.meta.url) },
  { version: 18, file: new URL('./migrations/018_p2_bible_reviews.sql', import.meta.url) },
  { version: 19, file: new URL('./migrations/019_wallet_gifts.sql', import.meta.url) },
  { version: 20, file: new URL('./migrations/020_production_runs.sql', import.meta.url) },
  { version: 21, file: new URL('./migrations/021_project_member_roles.sql', import.meta.url) },
  { version: 22, file: new URL('./migrations/022_runtime.sql', import.meta.url) },
  { version: 23, file: new URL('./migrations/023_researcher_role.sql', import.meta.url) },
]

export async function migratePostgres(pool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [1936748907, 1])
    await client.query('CREATE TABLE IF NOT EXISTS sparkle_schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())')
    const existing = await client.query('SELECT version, checksum FROM sparkle_schema_migrations')
    const applied = new Map(existing.rows.map(({ version, checksum }) => [version, checksum]))
    for (const migration of migrations) {
      const sql = await readFile(migration.file, 'utf8')
      const hash = (text) => createHash('sha256').update(text).digest('hex')
const lf = sql.replace(/\r\n/g, '\n')
const checksum = hash(lf)
if (applied.has(migration.version)) {
  const accepted = [checksum, hash(lf.replace(/\n/g, '\r\n'))]
  if (!accepted.includes(applied.get(migration.version))) throw new Error(`PostgreSQL migration ${migration.version} has changed since it was applied.`)
      continue
      }
      await client.query(sql)
      await client.query('INSERT INTO sparkle_schema_migrations (version, checksum) VALUES ($1, $2)', [migration.version, checksum])
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pool = await createPostgresPool()
  try {
    await migratePostgres(pool)
    console.log('PostgreSQL migrations applied.')
  } finally {
    await pool.end()
  }
}
