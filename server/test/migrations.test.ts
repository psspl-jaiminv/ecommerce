import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadMigrations, migrate, type Migration } from '../src/db/migrate.js'
import { createDb, type Db } from '../src/db/pool.js'
import { MIGRATIONS_DIR, createTestPool, describeWithDb } from './db.js'

/**
 * Runs the real migrations inside throwaway schemas, so the shared `public`
 * schema migrated by the global setup is never touched.
 */
const newSchemaName = () => `migration_test_${randomUUID().replaceAll('-', '')}`
const SCHEMA = newSchemaName()
const pool = createTestPool()
const db: Db = createDb(pool)
let migrations: Migration[]

function migrateSchema(schema: string) {
  return migrate({ pool, migrations, schema, logger: { info: () => {} } })
}

async function tablesInSchema(schema = SCHEMA): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = $1 AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
    [schema],
  )
  return rows.map((row) => row.table_name)
}

async function columns(table: string, schema = SCHEMA): Promise<Record<string, string>> {
  const { rows } = await db.query<{
    column_name: string
    data_type: string
    udt_name: string
    is_nullable: string
    column_default: string | null
  }>(
    `SELECT column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema, table],
  )
  return Object.fromEntries(
    rows.map((row) => [
      row.column_name,
      `${row.data_type === 'USER-DEFINED' ? row.udt_name : row.data_type} ${
        row.is_nullable === 'NO' ? 'not null' : 'null'
      }${row.column_default ? ` default ${row.column_default}` : ''}`,
    ]),
  )
}

async function indexDefinitions(table: string): Promise<string[]> {
  const { rows } = await db.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`,
    [SCHEMA, table],
  )
  return rows.map((row) => row.indexdef.replaceAll(`${SCHEMA}.`, ''))
}

/** Runs `fn` inside a transaction pinned to the test schema, then rolls back. */
async function inRolledBackTransaction(fn: (tx: Db) => Promise<void>): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL search_path TO "${SCHEMA}", public`)
    await fn(createDb(client))
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

async function insertUser(tx: Db, email = 'ada@example.com'): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, 'Ada', 'h') RETURNING id`,
    [email],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('user insert returned no id')
  return id
}

const SHA256_LENGTH_HASH = `'\\x${'ab'.repeat(32)}'`

beforeAll(async () => {
  migrations = await loadMigrations(MIGRATIONS_DIR)
  await migrateSchema(SCHEMA)
})

afterAll(async () => {
  await db.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`)
  await pool.end()
})

describeWithDb('migrations', () => {
  it('creates users, refresh_tokens, sessions and schema_migrations', async () => {
    expect(await tablesInSchema()).toEqual([
      'refresh_tokens',
      'schema_migrations',
      'sessions',
      'users',
    ])
  })

  it('records every migration file and applies nothing on a second run', async () => {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM "${SCHEMA}".schema_migrations ORDER BY id`,
    )
    expect(rows.map((row) => row.id)).toEqual([
      '001_auth.sql',
      '002_sessions.sql',
      '003_users_name_optional.sql',
    ])

    expect(await migrateSchema(SCHEMA)).toEqual({ applied: [] })
  })

  it('defines the users columns, with a citext email', async () => {
    expect(await columns('users')).toEqual({
      id: 'uuid not null default gen_random_uuid()',
      email: 'citext not null',
      name: 'text null',
      password_hash: 'text not null',
      created_at: 'timestamp with time zone not null default now()',
      updated_at: 'timestamp with time zone not null default now()',
    })
  })

  it('defines the refresh_tokens columns', async () => {
    expect(await columns('refresh_tokens')).toEqual({
      id: 'uuid not null default gen_random_uuid()',
      user_id: 'uuid not null',
      family_id: 'uuid not null',
      token_hash: 'bytea not null',
      expires_at: 'timestamp with time zone not null',
      revoked_at: 'timestamp with time zone null',
      replaced_by: 'uuid null',
      created_at: 'timestamp with time zone not null default now()',
    })
  })

  it('defines the sessions columns', async () => {
    expect(await columns('sessions')).toEqual({
      id_hash: 'bytea not null',
      user_id: 'uuid not null',
      expires_at: 'timestamp with time zone not null',
      created_at: 'timestamp with time zone not null default now()',
    })
  })

  it('indexes refresh_tokens by user_id, family_id and (uniquely) token_hash', async () => {
    const indexes = await indexDefinitions('refresh_tokens')
    expect(indexes).toContainEqual(expect.stringMatching(/^CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens USING btree \(user_id\)$/))
    expect(indexes).toContainEqual(expect.stringMatching(/^CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens USING btree \(family_id\)$/))
    expect(indexes).toContainEqual(expect.stringMatching(/^CREATE UNIQUE INDEX refresh_tokens_token_hash_key ON refresh_tokens USING btree \(token_hash\)$/))
  })

  it('indexes users.email uniquely and sessions by user_id and expires_at', async () => {
    expect(await indexDefinitions('users')).toContainEqual(
      expect.stringMatching(/^CREATE UNIQUE INDEX users_email_key ON users USING btree \(email\)$/),
    )
    const sessionIndexes = await indexDefinitions('sessions')
    expect(sessionIndexes).toContainEqual(expect.stringMatching(/\(user_id\)$/))
    expect(sessionIndexes).toContainEqual(expect.stringMatching(/\(expires_at\)$/))
  })

  it('treats emails case-insensitively for uniqueness and lookups', async () => {
    await inRolledBackTransaction(async (tx) => {
      await insertUser(tx, 'ada@example.com')
      const { rows } = await tx.query(`SELECT 1 FROM users WHERE email = 'ADA@example.com'`)
      expect(rows).toHaveLength(1)

      // Last: the violation aborts the transaction.
      await expect(insertUser(tx, 'Ada@Example.COM')).rejects.toMatchObject({
        code: '23505',
        constraint: 'users_email_key',
      })
    })
  })

  it('accepts users without a name', async () => {
    await inRolledBackTransaction(async (tx) => {
      const { rows } = await tx.query<{ name: string | null }>(
        `INSERT INTO users (email, password_hash) VALUES ('ada@example.com', 'h') RETURNING name`,
      )
      expect(rows).toEqual([{ name: null }])
    })
  })

  it('generates refresh token ids and accepts only 32-byte token hashes', async () => {
    await inRolledBackTransaction(async (tx) => {
      const userId = await insertUser(tx)
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
         VALUES ($1, gen_random_uuid(), ${SHA256_LENGTH_HASH}, now() + interval '7 days')
         RETURNING id`,
        [userId],
      )
      expect(rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/)

      await expect(
        tx.query(
          `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
           VALUES ($1, gen_random_uuid(), '\\x01', now())`,
          [userId],
        ),
      ).rejects.toMatchObject({ code: '23514' })
    })
  })

  it('rejects duplicate refresh token hashes', async () => {
    await inRolledBackTransaction(async (tx) => {
      const userId = await insertUser(tx)
      const insert = `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
                      VALUES ($1, gen_random_uuid(), ${SHA256_LENGTH_HASH}, now())`
      await tx.query(insert, [userId])
      await expect(tx.query(insert, [userId])).rejects.toMatchObject({ code: '23505' })
    })
  })

  it('deletes a user’s refresh tokens and sessions with the user', async () => {
    await inRolledBackTransaction(async (tx) => {
      const userId = await insertUser(tx)
      await tx.query(
        `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
         VALUES ($1, gen_random_uuid(), ${SHA256_LENGTH_HASH}, now())`,
        [userId],
      )
      await tx.query(
        `INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('\\x01', $1, now())`,
        [userId],
      )

      await tx.query('DELETE FROM users WHERE id = $1', [userId])

      const { rows } = await tx.query<{ tokens: string; sessions: string }>(
        `SELECT (SELECT count(*) FROM refresh_tokens) AS tokens,
                (SELECT count(*) FROM sessions) AS sessions`,
      )
      expect(rows[0]).toEqual({ tokens: '0', sessions: '0' })
    })
  })

  it('rejects refresh tokens for unknown users', async () => {
    await inRolledBackTransaction(async (tx) => {
      await expect(
        tx.query(
          `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
           VALUES (gen_random_uuid(), gen_random_uuid(), ${SHA256_LENGTH_HASH}, now())`,
        ),
      ).rejects.toMatchObject({ code: '23503' })
    })
  })
})

describeWithDb('migrations on a database created by the former node-pg-migrate setup', () => {
  const legacy = newSchemaName()

  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS "${legacy}" CASCADE`)
  })

  it('adopts the existing tables, keeps their data and converts email to citext', async () => {
    await db.query(`CREATE SCHEMA "${legacy}"`)
    await db.query(`
      CREATE TABLE "${legacy}".users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL,
        name text NOT NULL,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT users_email_lowercase CHECK (email = lower(email))
      );
      CREATE UNIQUE INDEX users_email_key ON "${legacy}".users (email);
      CREATE TABLE "${legacy}".sessions (
        id_hash bytea PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES "${legacy}".users (id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO "${legacy}".users (email, name, password_hash) VALUES ('ada@example.com', 'Ada', 'h');
    `)

    expect(await migrateSchema(legacy)).toEqual({
      applied: ['001_auth.sql', '002_sessions.sql', '003_users_name_optional.sql'],
    })

    expect(await tablesInSchema(legacy)).toEqual([
      'refresh_tokens',
      'schema_migrations',
      'sessions',
      'users',
    ])
    expect((await columns('users', legacy)).email).toBe('citext not null')
    const { rows } = await db.query<{ email: string }>(`SELECT email FROM "${legacy}".users`)
    expect(rows).toEqual([{ email: 'ada@example.com' }])
  })
})
