import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getTestDatabaseUrl } from '../../test/env.js'
import { MigrationError, loadMigrations, migrate, type Migration } from './migrate.js'
import { createDb, createPool } from './pool.js'

const silent = { info: () => {} }

describe('loadMigrations', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'migrations-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function files(entries: Record<string, string>): Promise<void> {
    for (const [name, sql] of Object.entries(entries)) await writeFile(join(dir, name), sql)
  }

  it('returns .sql files ordered by their numeric prefix, ignoring other files', async () => {
    await files({
      '10_ten.sql': 'SELECT 10',
      '002_two.sql': 'SELECT 2',
      '1_one.sql': 'SELECT 1',
      'README.md': '# not a migration',
    })

    expect(await loadMigrations(dir)).toEqual([
      { id: '1_one.sql', version: 1, sql: 'SELECT 1' },
      { id: '002_two.sql', version: 2, sql: 'SELECT 2' },
      { id: '10_ten.sql', version: 10, sql: 'SELECT 10' },
    ])
  })

  it('rejects a .sql file without a numeric prefix', async () => {
    await files({ 'create_users.sql': 'SELECT 1' })

    await expect(loadMigrations(dir)).rejects.toThrow(
      new MigrationError(
        'Invalid migration file name "create_users.sql": expected <number>_<name>.sql',
      ),
    )
  })

  it('rejects two files with the same version number', async () => {
    await files({ '001_a.sql': 'SELECT 1', '1_b.sql': 'SELECT 1' })

    await expect(loadMigrations(dir)).rejects.toThrow(/share the version number 1/)
  })
})

describe('migrate', () => {
  const pool = createPool({ databaseUrl: getTestDatabaseUrl() })
  const db = createDb(pool)
  let schema: string

  beforeEach(() => {
    schema = `migrate_test_${randomUUID().replaceAll('-', '')}`
  })
  afterEach(async () => {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  })
  afterAll(async () => {
    await pool.end()
  })

  const migration = (version: number, name: string, sql: string): Migration => ({
    id: `${String(version).padStart(3, '0')}_${name}.sql`,
    version,
    sql,
  })
  const createThings = migration(1, 'things', 'CREATE TABLE things (id int PRIMARY KEY)')
  const seedThings = migration(2, 'seed', 'INSERT INTO things VALUES (1); INSERT INTO things VALUES (2)')

  const run = (migrations: readonly Migration[]) =>
    migrate({ pool, migrations, schema, logger: silent })

  async function recorded(): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM "${schema}".schema_migrations ORDER BY id`,
    )
    return rows.map((row) => row.id)
  }

  async function thingCount(): Promise<string | undefined> {
    const { rows } = await db.query<{ count: string }>(`SELECT count(*) FROM "${schema}".things`)
    return rows[0]?.count
  }

  it('applies pending migrations once and is a no-op on the second run', async () => {
    expect(await run([createThings, seedThings])).toEqual({
      applied: ['001_things.sql', '002_seed.sql'],
    })
    expect(await recorded()).toEqual(['001_things.sql', '002_seed.sql'])
    expect(await thingCount()).toBe('2')

    expect(await run([createThings, seedThings])).toEqual({ applied: [] })
    expect(await thingCount()).toBe('2')
  })

  it('applies only migrations added since the last run', async () => {
    await run([createThings])

    expect(await run([createThings, seedThings])).toEqual({ applied: ['002_seed.sql'] })
  })

  it('logs each applied migration', async () => {
    const lines: string[] = []

    await migrate({ pool, migrations: [createThings], schema, logger: { info: (l) => lines.push(l) } })

    expect(lines).toEqual(['Applied migration 001_things.sql'])
  })

  it('rolls back a failing migration, keeps earlier ones and reports the file', async () => {
    const broken = migration(3, 'broken', 'INSERT INTO things VALUES (3); SELECT * FROM missing_table')

    await expect(run([createThings, seedThings, broken])).rejects.toThrow(
      /^Migration 003_broken\.sql failed: relation "missing_table" does not exist$/,
    )

    expect(await recorded()).toEqual(['001_things.sql', '002_seed.sql'])
    expect(await thingCount()).toBe('2') // the INSERT before the failure was rolled back
  })

  it('serialises concurrent runs so each migration is applied exactly once', async () => {
    const results = await Promise.all([run([createThings, seedThings]), run([createThings, seedThings])])

    expect(results.flatMap((result) => result.applied).sort()).toEqual([
      '001_things.sql',
      '002_seed.sql',
    ])
    expect(await thingCount()).toBe('2')
  })

  it('does not leak the schema search_path into pooled connections', async () => {
    await run([createThings])

    const { rows } = await db.query<{ exists: boolean }>(
      `SELECT to_regclass('things') IS NOT NULL AS exists`,
    )
    expect(rows[0]?.exists).toBe(false)
  })

  it('rejects an unsafe schema name before touching the database', async () => {
    await expect(
      migrate({ pool, migrations: [], schema: 'x"; DROP TABLE users; --', logger: silent }),
    ).rejects.toThrow(MigrationError)
  })
})
