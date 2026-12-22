import { readFile } from 'node:fs/promises'
import pg from 'pg'

export async function createPostgresPool(env = process.env) {
  const connectionString = env.DATABASE_URL?.trim()
  const host = env.PGHOST?.trim()
  if (!connectionString && !host) throw new Error('Set DATABASE_URL or PGHOST for PostgreSQL.')
  if (connectionString) {
    const url = new URL(connectionString)
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must use the postgres or postgresql protocol.')
    if (url.searchParams.has('sslmode') || url.searchParams.has('sslcert') || url.searchParams.has('sslkey') || url.searchParams.has('sslrootcert')) {
      throw new Error('Configure TLS using PG_SSL and PG_SSL_CA_FILE instead of SSL parameters in DATABASE_URL.')
    }
  }
  const sslMode = env.PG_SSL?.trim() || 'verify'
  if (!['verify', 'disable'].includes(sslMode)) throw new Error('PG_SSL must be verify or disable.')
  const caPath = env.PG_SSL_CA_FILE?.trim()
  if (sslMode === 'verify' && !caPath) throw new Error('Set PG_SSL_CA_FILE to the trusted RDS CA certificate bundle.')
  const ssl = sslMode === 'verify' ? { ca: await readFile(caPath, 'utf8'), rejectUnauthorized: true } : false
  const pool = new pg.Pool({
    connectionString,
    ...(connectionString ? {} : { host, port: env.PGPORT ? Number(env.PGPORT) : 5432, user: env.PGUSER, database: env.PGDATABASE, password: env.PGPASSWORD }),
    ssl,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 30_000,
    idleTimeoutMillis: 30_000,
    query_timeout: 30_000,
    statement_timeout: 30_000,
  })
  pool.on('error', (error) => {
    console.error('Unexpected idle PostgreSQL client error:', error?.code || error?.message || error)
  })
  return pool
}
