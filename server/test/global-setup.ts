import { loadMigrations, migrate } from '../src/db/migrate.js'
import { createPool } from '../src/db/pool.js'
import { MIGRATIONS_DIR } from './db.js'
import { getTestDatabaseUrl } from './env.js'

/** Vitest global setup: bring the test database schema up to date once per run. */
export default async function setup(): Promise<void> {
  const pool = createPool({ databaseUrl: getTestDatabaseUrl() })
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
