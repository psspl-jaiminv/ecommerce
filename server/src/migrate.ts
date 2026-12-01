/**
 * `npm run db:migrate [dir]`: applies pending SQL migrations to DATABASE_URL.
 * `dir` defaults to `server/migrations`, relative to the working directory.
 */
import { resolve } from 'node:path'
import { config as loadDotenv } from 'dotenv'
import { ConfigError, loadDatabaseConfig } from './config.js'
import { MigrationError, loadMigrations, migrate } from './db/migrate.js'
import { createPool } from './db/pool.js'

const DEFAULT_MIGRATIONS_DIR = 'server/migrations'

async function main(): Promise<void> {
  loadDotenv({ quiet: true })
  const { databaseUrl } = loadDatabaseConfig()
  const dir = resolve(process.argv[2] ?? DEFAULT_MIGRATIONS_DIR)

  const migrations = await loadMigrations(dir)
  const pool = createPool({ databaseUrl })
  try {
    const { applied } = await migrate({ pool, migrations })
    console.info(
      applied.length === 0
        ? 'Database is up to date; no migrations applied'
        : `Applied ${applied.length} migration(s)`,
    )
  } finally {
    await pool.end()
  }
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError || err instanceof MigrationError) {
    console.error(err.message)
  } else {
    console.error('Migration failed', err)
  }
  process.exitCode = 1
})
