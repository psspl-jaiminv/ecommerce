import { loadMigrations, migrate } from '../src/db/migrate.js'
import { createPool } from '../src/db/pool.js'
import { MIGRATIONS_DIR } from './db.js'
import { findTestDatabaseUrl } from './env.js'

/** Vitest global setup: bring the test database schema up to date once per run. */
export default async function setup(): Promise<void> {
  const databaseUrl = findTestDatabaseUrl()
  if (databaseUrl === undefined) {
    console.warn(
      '\n[server tests] TEST_DATABASE_URL is not set: database-backed tests are skipped. ' +
        'Start Postgres (npm run db:up) and set TEST_DATABASE_URL to run them (see .env.example).\n',
    )
    return
  }

  const pool = createPool({ databaseUrl })
  try {
    await migrate({
      pool,
      migrations: await loadMigrations(MIGRATIONS_DIR),
      logger: { info: () => {} },
    })
  } finally {
    await pool.end()
  }
}
