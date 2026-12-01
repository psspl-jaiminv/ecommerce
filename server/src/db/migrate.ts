import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import type { Logger } from '../logger.js'

/** One SQL file from the migrations directory. */
export interface Migration {
  /** The file name, e.g. `001_auth.sql`. Recorded in `schema_migrations.id`. */
  readonly id: string
  /** Numeric prefix of the file name; migrations run in ascending order of it. */
  readonly version: number
  readonly sql: string
}

export interface MigrateResult {
  /** Ids of the migrations applied by this run, in order. Empty when the schema was up to date. */
  readonly applied: readonly string[]
}

export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'MigrationError'
  }
}

/** `<number>_<name>.sql`, e.g. `001_auth.sql`. */
const MIGRATION_FILE = /^(\d+)_[A-Za-z0-9_-]+\.sql$/
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/
/**
 * Key of the session-level advisory lock held while migrating, so two
 * processes started at once (e.g. two replicas booting) cannot both apply a file.
 */
const MIGRATION_LOCK_KEY = 4_206_917_311

/**
 * Reads `*.sql` files from `dir`, sorted by their numeric prefix.
 * Throws a {@link MigrationError} for a `.sql` file that does not follow the
 * naming scheme or for two files sharing a prefix, rather than guessing an order.
 */
export async function loadMigrations(dir: string): Promise<Migration[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))

  const versions = new Map<number, string>()
  const parsed = files.map((file) => {
    const match = MIGRATION_FILE.exec(file.name)
    if (!match?.[1]) {
      throw new MigrationError(
        `Invalid migration file name "${file.name}": expected <number>_<name>.sql`,
      )
    }
    const version = Number(match[1])
    const clash = versions.get(version)
    if (clash) {
      throw new MigrationError(
        `Migrations "${clash}" and "${file.name}" share the version number ${version}`,
      )
    }
    versions.set(version, file.name)
    return { id: file.name, version }
  })

  parsed.sort((a, b) => a.version - b.version)
  return Promise.all(
    parsed.map(async ({ id, version }) => ({
      id,
      version,
      sql: await readFile(join(dir, id), 'utf8'),
    })),
  )
}

export interface MigrateOptions {
  readonly pool: Pick<pg.Pool, 'connect'>
  readonly migrations: readonly Migration[]
  /**
   * Schema to migrate (created if missing). Defaults to the connection's
   * current schema. Tests use it to migrate a throwaway schema.
   */
  readonly schema?: string
  readonly logger?: Pick<Logger, 'info'>
}

/**
 * Applies every migration that is not yet recorded in `schema_migrations`,
 * in order, each in its own transaction together with its bookkeeping row.
 * Idempotent: a second run applies nothing. A failing migration is rolled
 * back, stops the run and is reported as a {@link MigrationError}; the ones
 * before it stay applied.
 *
 * Because every file runs inside a transaction, statements that cannot
 * (e.g. `CREATE INDEX CONCURRENTLY`) are not supported.
 */
export async function migrate({
  pool,
  migrations,
  schema,
  logger = console,
}: MigrateOptions): Promise<MigrateResult> {
  if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
    throw new MigrationError(`Invalid schema name "${schema}"`)
  }

  const client = await pool.connect()
  let failed = false
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
    try {
      if (schema !== undefined) {
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
        // `public` stays on the path so shared extensions (e.g. citext) resolve.
        await client.query(`SET search_path TO "${schema}", public`)
      }
      return await applyPending(client, migrations, logger)
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
    }
  } catch (err) {
    failed = true
    throw err
  } finally {
    // A connection whose search_path was changed, or that failed, is discarded
    // rather than handed back to the pool.
    client.release(failed || schema !== undefined)
  }
}

async function applyPending(
  client: pg.PoolClient,
  migrations: readonly Migration[],
  logger: Pick<Logger, 'info'>,
): Promise<MigrateResult> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         text        PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`)
  const { rows } = await client.query<{ id: string }>('SELECT id FROM schema_migrations')
  const done = new Set(rows.map((row) => row.id))

  const applied: string[] = []
  for (const migration of migrations) {
    if (done.has(migration.id)) continue
    await applyOne(client, migration)
    logger.info(`Applied migration ${migration.id}`)
    applied.push(migration.id)
  }
  return { applied }
}

async function applyOne(client: pg.PoolClient, migration: Migration): Promise<void> {
  await client.query('BEGIN')
  try {
    // No parameters: pg sends a simple query, which may hold several statements.
    await client.query(migration.sql)
    await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id])
    await client.query('COMMIT')
  } catch (cause) {
    await client.query('ROLLBACK')
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new MigrationError(`Migration ${migration.id} failed: ${reason}`, { cause })
  }
}
