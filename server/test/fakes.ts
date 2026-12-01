import { randomUUID } from 'node:crypto'
import type { PasswordHasher } from '../src/auth/passwords.js'
import type { AuthRepository } from '../src/auth/repository.js'
import type { RefreshTokenRecord } from '../src/auth/user.js'
import type { Clock } from '../src/clock.js'

/** Instant, deterministic stand-in for argon2. */
export const fakePasswordHasher: PasswordHasher = {
  hash: (password) => Promise.resolve(`fake-hash:${password}`),
  verify: (hash, password) => Promise.resolve(hash === `fake-hash:${password}`),
}

/** A clock that only moves when told to. */
export interface FakeClock {
  readonly clock: Clock
  advanceBy(ms: number): void
}

export function createFakeClock(start = new Date('2026-06-01T12:00:00Z')): FakeClock {
  let now = start.getTime()
  return {
    clock: () => new Date(now),
    advanceBy(ms) {
      now += ms
    },
  }
}

interface StoredUser {
  readonly id: string
  readonly email: string
  readonly passwordHash: string
  readonly createdAt: Date
}

interface StoredToken {
  readonly id: string
  readonly userId: string
  readonly familyId: string
  readonly tokenHash: string
  readonly expiresAt: Date
  revokedAt: Date | null
  replacedBy: string | null
}

export interface FakeAuthRepository extends AuthRepository {
  /** Every stored refresh token, for assertions. */
  readonly tokens: () => readonly Readonly<StoredToken>[]
  /** Every stored user including the password hash, for assertions. */
  readonly users: () => readonly Readonly<StoredUser>[]
}

/**
 * In-memory {@link AuthRepository} with the same observable semantics as the
 * Postgres one: case-insensitive unique emails and a conditional revoke.
 * `server/src/auth/repository.test.ts` checks the real one against Postgres.
 */
export function createFakeAuthRepository(): FakeAuthRepository {
  const users = new Map<string, StoredUser>()
  const tokens = new Map<string, StoredToken>()

  const toRecord = (t: StoredToken): RefreshTokenRecord => ({
    id: t.id,
    userId: t.userId,
    familyId: t.familyId,
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
  })
  const publicUser = ({ id, email, createdAt }: StoredUser) => ({ id, email, createdAt })
  const findByEmail = (email: string) =>
    [...users.values()].find((u) => u.email.toLowerCase() === email.toLowerCase())

  return {
    users: () => [...users.values()],
    tokens: () => [...tokens.values()],

    async createUser({ email, passwordHash }) {
      if (findByEmail(email)) return { ok: false, reason: 'email_taken' }
      const user: StoredUser = { id: randomUUID(), email, passwordHash, createdAt: new Date() }
      users.set(user.id, user)
      return { ok: true, user: publicUser(user) }
    },

    async findUserByEmail(email) {
      const user = findByEmail(email)
      return user ? { user: publicUser(user), passwordHash: user.passwordHash } : null
    },

    async findUserById(id) {
      const user = users.get(id)
      return user ? publicUser(user) : null
    },

    async insertRefreshToken({ userId, familyId, tokenHash, expiresAt }) {
      const hex = tokenHash.toString('hex')
      if ([...tokens.values()].some((t) => t.tokenHash === hex)) {
        throw new Error('duplicate token_hash')
      }
      const token: StoredToken = {
        id: randomUUID(),
        userId,
        familyId,
        tokenHash: hex,
        expiresAt,
        revokedAt: null,
        replacedBy: null,
      }
      tokens.set(token.id, token)
      return toRecord(token)
    },

    async findRefreshTokenByHash(tokenHash) {
      const hex = tokenHash.toString('hex')
      const token = [...tokens.values()].find((t) => t.tokenHash === hex)
      return token ? toRecord(token) : null
    },

    async revokeRefreshToken(id, revokedAt) {
      const token = tokens.get(id)
      if (!token || token.revokedAt !== null) return false
      token.revokedAt = revokedAt
      return true
    },

    async revokeRefreshTokenFamily(familyId, revokedAt) {
      for (const token of tokens.values()) {
        if (token.familyId === familyId && token.revokedAt === null) token.revokedAt = revokedAt
      }
    },

    async markRefreshTokenReplaced(id, replacedById) {
      const token = tokens.get(id)
      if (token) token.replacedBy = replacedById
    },

    async deleteExpiredRefreshTokens(userId, now) {
      let deleted = 0
      for (const [id, token] of tokens) {
        if (token.userId === userId && token.expiresAt.getTime() <= now.getTime()) {
          tokens.delete(id)
          deleted++
        }
      }
      return deleted
    },
  }
}
