import type { Db } from '../db/pool.js'
import type {
  NewRefreshToken,
  NewUser,
  PublicUser,
  RefreshTokenRecord,
  UserCredentials,
} from './user.js'

export type CreateUserResult =
  | { readonly ok: true; readonly user: PublicUser }
  | { readonly ok: false; readonly reason: 'email_taken' }

/** Typed persistence for users and refresh tokens. Raw refresh tokens never reach this layer. */
export interface AuthRepository {
  /** Emails are unique case-insensitively (`citext`). */
  createUser(user: NewUser): Promise<CreateUserResult>
  /** The only query that reads `password_hash`. Case-insensitive. */
  findUserByEmail(email: string): Promise<UserCredentials | null>
  findUserById(id: string): Promise<PublicUser | null>

  insertRefreshToken(token: NewRefreshToken): Promise<RefreshTokenRecord>
  findRefreshTokenByHash(tokenHash: Buffer): Promise<RefreshTokenRecord | null>
  /**
   * Revokes the token if it is still active. Resolves `true` only for the call
   * that revoked it, so two concurrent rotations of one token cannot both win.
   */
  revokeRefreshToken(id: string, revokedAt: Date): Promise<boolean>
  /** Revokes every still-active token of the family. */
  revokeRefreshTokenFamily(familyId: string, revokedAt: Date): Promise<void>
  markRefreshTokenReplaced(id: string, replacedById: string): Promise<void>
  /** Deletes the user's tokens that expired at or before `now`; resolves to the number deleted. */
  deleteExpiredRefreshTokens(userId: string, now: Date): Promise<number>
}

/** Columns of a {@link PublicUser}; `password_hash` is deliberately absent. */
const PUBLIC_USER_COLUMNS = 'id, email, created_at'
const REFRESH_TOKEN_COLUMNS = 'id, user_id, family_id, expires_at, revoked_at'

type PublicUserRow = { id: string; email: string; created_at: Date }
type RefreshTokenRow = {
  id: string
  user_id: string
  family_id: string
  expires_at: Date
  revoked_at: Date | null
}

const toPublicUser = (row: PublicUserRow): PublicUser => ({
  id: row.id,
  email: row.email,
  createdAt: row.created_at,
})

const toRefreshToken = (row: RefreshTokenRow): RefreshTokenRecord => ({
  id: row.id,
  userId: row.user_id,
  familyId: row.family_id,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
})

const UNIQUE_VIOLATION = '23505'
const EMAIL_UNIQUE_INDEX = 'users_email_key'
const INVALID_TEXT_REPRESENTATION = '22P02'

function pgErrorFields(err: unknown): { code?: unknown; constraint?: unknown } {
  return typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {}
}

function firstRow<T>(rows: readonly T[], statement: string): T {
  const row = rows[0]
  if (row === undefined) throw new Error(`${statement} returned no row`)
  return row
}

export function createAuthRepository(db: Db): AuthRepository {
  return {
    async createUser({ email, passwordHash }) {
      try {
        const { rows } = await db.query<PublicUserRow>(
          `INSERT INTO users (email, password_hash) VALUES ($1, $2)
           RETURNING ${PUBLIC_USER_COLUMNS}`,
          [email, passwordHash],
        )
        return { ok: true, user: toPublicUser(firstRow(rows, 'INSERT INTO users')) }
      } catch (err) {
        const { code, constraint } = pgErrorFields(err)
        if (code === UNIQUE_VIOLATION && constraint === EMAIL_UNIQUE_INDEX) {
          return { ok: false, reason: 'email_taken' }
        }
        throw err
      }
    },

    async findUserByEmail(email) {
      const { rows } = await db.query<PublicUserRow & { password_hash: string }>(
        `SELECT ${PUBLIC_USER_COLUMNS}, password_hash FROM users WHERE email = $1`,
        [email],
      )
      const row = rows[0]
      return row ? { user: toPublicUser(row), passwordHash: row.password_hash } : null
    },

    async findUserById(id) {
      try {
        const { rows } = await db.query<PublicUserRow>(
          `SELECT ${PUBLIC_USER_COLUMNS} FROM users WHERE id = $1`,
          [id],
        )
        const row = rows[0]
        return row ? toPublicUser(row) : null
      } catch (err) {
        // Not a uuid (e.g. a token signed for another system): no such user.
        if (pgErrorFields(err).code === INVALID_TEXT_REPRESENTATION) return null
        throw err
      }
    },

    async insertRefreshToken({ userId, familyId, tokenHash, expiresAt }) {
      const { rows } = await db.query<RefreshTokenRow>(
        `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING ${REFRESH_TOKEN_COLUMNS}`,
        [userId, familyId, tokenHash, expiresAt],
      )
      return toRefreshToken(firstRow(rows, 'INSERT INTO refresh_tokens'))
    },

    async findRefreshTokenByHash(tokenHash) {
      const { rows } = await db.query<RefreshTokenRow>(
        `SELECT ${REFRESH_TOKEN_COLUMNS} FROM refresh_tokens WHERE token_hash = $1`,
        [tokenHash],
      )
      const row = rows[0]
      return row ? toRefreshToken(row) : null
    },

    async revokeRefreshToken(id, revokedAt) {
      const { rowCount } = await db.query(
        `UPDATE refresh_tokens SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`,
        [id, revokedAt],
      )
      return rowCount === 1
    },

    async revokeRefreshTokenFamily(familyId, revokedAt) {
      await db.query(
        `UPDATE refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
        [familyId, revokedAt],
      )
    },

    async markRefreshTokenReplaced(id, replacedById) {
      await db.query(`UPDATE refresh_tokens SET replaced_by = $2 WHERE id = $1`, [
        id,
        replacedById,
      ])
    },

    async deleteExpiredRefreshTokens(userId, now) {
      const { rowCount } = await db.query(
        `DELETE FROM refresh_tokens WHERE user_id = $1 AND expires_at <= $2`,
        [userId, now],
      )
      return rowCount ?? 0
    },
  }
}
