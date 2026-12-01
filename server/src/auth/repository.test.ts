import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { createTestDb, describeWithDb, truncateAll } from '../../test/db.js'
import { createAuthRepository } from './repository.js'
import { hashRefreshToken } from './tokens.js'

const { db, pool } = createTestDb()
const repo = createAuthRepository(db)

const inOneHour = () => new Date(Date.now() + 3_600_000)

async function createAda(email = 'ada@example.com') {
  const result = await repo.createUser({ email, passwordHash: '$argon2id$fake' })
  if (!result.ok) throw new Error('createUser failed')
  return result.user
}

async function insertToken(userId: string, familyId: string = randomUUID(), raw: string = randomUUID()) {
  return repo.insertRefreshToken({
    userId,
    familyId,
    tokenHash: hashRefreshToken(raw),
    expiresAt: inOneHour(),
  })
}

beforeEach(async () => {
  await truncateAll(db)
})

afterAll(async () => {
  await pool.end()
})

describeWithDb('auth repository: users', () => {
  it('creates a user without a name and returns it without the hash', async () => {
    const user = await createAda()

    expect(user).toEqual({ id: expect.any(String), email: 'ada@example.com', createdAt: expect.any(Date) })
    expect(await repo.findUserById(user.id)).toEqual(user)
  })

  it('reports a duplicate email, in any letter case, as email_taken', async () => {
    await createAda()

    expect(await repo.createUser({ email: 'ADA@example.com', passwordHash: 'h' })).toEqual({
      ok: false,
      reason: 'email_taken',
    })
  })

  it('finds credentials by email case-insensitively', async () => {
    const user = await createAda()

    expect(await repo.findUserByEmail('Ada@Example.com')).toEqual({
      user,
      passwordHash: '$argon2id$fake',
    })
    expect(await repo.findUserByEmail('bob@example.com')).toBeNull()
  })

  it('returns null for unknown and non-uuid ids', async () => {
    expect(await repo.findUserById(randomUUID())).toBeNull()
    expect(await repo.findUserById('not-a-uuid')).toBeNull()
  })

  it('treats input as data, not SQL', async () => {
    expect(await repo.findUserByEmail("' OR '1'='1")).toBeNull()
  })
})

describeWithDb('auth repository: refresh tokens', () => {
  it('stores a token by hash and finds it again', async () => {
    const user = await createAda()
    const familyId = randomUUID()

    const inserted = await insertToken(user.id, familyId, 'raw-token')

    expect(inserted).toEqual({
      id: expect.any(String),
      userId: user.id,
      familyId,
      expiresAt: expect.any(Date),
      revokedAt: null,
    })
    expect(await repo.findRefreshTokenByHash(hashRefreshToken('raw-token'))).toEqual(inserted)
    expect(await repo.findRefreshTokenByHash(hashRefreshToken('other'))).toBeNull()
  })

  it('revokes a token exactly once', async () => {
    const user = await createAda()
    const token = await insertToken(user.id)
    const at = new Date('2026-06-01T12:00:00Z')

    expect(await repo.revokeRefreshToken(token.id, at)).toBe(true)
    expect(await repo.revokeRefreshToken(token.id, new Date())).toBe(false)

    const { rows } = await db.query<{ revoked_at: Date }>(
      `SELECT revoked_at FROM refresh_tokens WHERE id = $1`,
      [token.id],
    )
    expect(rows[0]?.revoked_at).toEqual(at)
  })

  it('lets only one of two concurrent revokes win', async () => {
    const user = await createAda()
    const token = await insertToken(user.id)

    const results = await Promise.all([
      repo.revokeRefreshToken(token.id, new Date()),
      repo.revokeRefreshToken(token.id, new Date()),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('revokes every active token of a family and nothing else', async () => {
    const user = await createAda()
    const familyId = randomUUID()
    const a = await insertToken(user.id, familyId)
    const b = await insertToken(user.id, familyId)
    const other = await insertToken(user.id)
    const earlier = new Date('2026-01-01T00:00:00Z')
    await repo.revokeRefreshToken(a.id, earlier)

    await repo.revokeRefreshTokenFamily(familyId, new Date())

    const { rows } = await db.query<{ id: string; revoked_at: Date | null }>(
      `SELECT id, revoked_at FROM refresh_tokens`,
    )
    const revokedAt = new Map(rows.map((row) => [row.id, row.revoked_at]))
    expect(revokedAt.get(a.id)).toEqual(earlier)
    expect(revokedAt.get(b.id)).not.toBeNull()
    expect(revokedAt.get(other.id)).toBeNull()
  })

  it('records the replacement of a rotated token', async () => {
    const user = await createAda()
    const old = await insertToken(user.id)
    const next = await insertToken(user.id, old.familyId)

    await repo.markRefreshTokenReplaced(old.id, next.id)

    const { rows } = await db.query<{ replaced_by: string }>(
      `SELECT replaced_by FROM refresh_tokens WHERE id = $1`,
      [old.id],
    )
    expect(rows[0]?.replaced_by).toBe(next.id)
  })

  it('deletes only the given user’s expired tokens', async () => {
    const ada = await createAda()
    const bob = await createAda('bob@example.com')
    await insertToken(ada.id)
    await insertToken(bob.id)
    const later = new Date(Date.now() + 2 * 3_600_000)

    expect(await repo.deleteExpiredRefreshTokens(ada.id, later)).toBe(1)
    expect(await repo.deleteExpiredRefreshTokens(ada.id, later)).toBe(0)
    const { rows } = await db.query<{ count: string }>(`SELECT count(*) FROM refresh_tokens`)
    expect(rows[0]?.count).toBe('1')
  })
})
