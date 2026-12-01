import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock.js'
import type { Logger } from '../logger.js'
import type { PasswordHasher, PasswordVerifier } from './passwords.js'
import type { AuthRepository } from './repository.js'
import type { AccessTokens } from './tokens.js'
import { generateRefreshToken, hashRefreshToken } from './tokens.js'
import type { PublicUser } from './user.js'

export interface Credentials {
  /** Already normalised (trimmed, lower-cased). */
  readonly email: string
  readonly password: string
}

export interface IssuedRefreshToken {
  /** Raw token for the cookie. Never persist or log it. */
  readonly token: string
  readonly expiresAt: Date
}

export interface IssuedTokens {
  readonly accessToken: string
  readonly refreshToken: IssuedRefreshToken
}

export interface AuthSession extends IssuedTokens {
  readonly user: PublicUser
}

type Failure<E extends string> = { readonly ok: false; readonly error: E }
type Success<T> = { readonly ok: true } & T

export type SignupResult = Success<AuthSession> | Failure<'EMAIL_TAKEN'>
export type LoginResult = Success<AuthSession> | Failure<'INVALID_CREDENTIALS'>
/**
 * `REFRESH_TOKEN_REUSED`: an already-rotated or logged-out token was presented
 * again, so its whole family has been revoked.
 */
export type RefreshResult =
  | Success<IssuedTokens>
  | Failure<'INVALID_REFRESH_TOKEN' | 'REFRESH_TOKEN_REUSED'>

export interface AuthService {
  signup(credentials: Credentials): Promise<SignupResult>
  /** Identical failure for an unknown email and a wrong password. */
  login(credentials: Credentials): Promise<LoginResult>
  /** Rotates the refresh token: the presented one is revoked and replaced in the same family. */
  refresh(refreshToken: string): Promise<RefreshResult>
  /** Revokes the token if it is active. Idempotent: unknown or revoked tokens are ignored. */
  logout(refreshToken: string): Promise<void>
  getUser(userId: string): Promise<PublicUser | null>
}

export interface AuthServiceDeps {
  readonly repository: AuthRepository
  readonly passwordHasher: PasswordHasher
  readonly passwordVerifier: PasswordVerifier
  readonly accessTokens: AccessTokens
  readonly refreshTokenTtlSec: number
  readonly clock: Clock
  readonly logger: Logger
}

export function createAuthService({
  repository,
  passwordHasher,
  passwordVerifier,
  accessTokens,
  refreshTokenTtlSec,
  clock,
  logger,
}: AuthServiceDeps): AuthService {
  async function issueRefreshToken(
    userId: string,
    familyId: string,
  ): Promise<{ id: string; issued: IssuedRefreshToken }> {
    const token = generateRefreshToken()
    const expiresAt = new Date(clock().getTime() + refreshTokenTtlSec * 1000)
    const record = await repository.insertRefreshToken({
      userId,
      familyId,
      tokenHash: hashRefreshToken(token),
      expiresAt,
    })
    return { id: record.id, issued: { token, expiresAt } }
  }

  /** Starts a new token family, e.g. on signup or login. */
  async function startSession(user: PublicUser): Promise<AuthSession> {
    const [accessToken, refresh] = await Promise.all([
      accessTokens.sign(user.id),
      issueRefreshToken(user.id, randomUUID()),
    ])
    return { user, accessToken, refreshToken: refresh.issued }
  }

  async function pruneExpiredTokens(userId: string): Promise<void> {
    try {
      await repository.deleteExpiredRefreshTokens(userId, clock())
    } catch (err) {
      // Housekeeping only; never fail a login because of it.
      logger.error('Failed to delete expired refresh tokens', err)
    }
  }

  async function revokeFamilyOnReuse(
    familyId: string,
    now: Date,
  ): Promise<Failure<'REFRESH_TOKEN_REUSED'>> {
    await repository.revokeRefreshTokenFamily(familyId, now)
    // The family id identifies the login, never the token itself.
    logger.info(`Refresh token reuse detected; revoked token family ${familyId}`)
    return { ok: false, error: 'REFRESH_TOKEN_REUSED' }
  }

  return {
    async signup({ email, password }) {
      const passwordHash = await passwordHasher.hash(password)
      const created = await repository.createUser({ email, passwordHash })
      if (!created.ok) return { ok: false, error: 'EMAIL_TAKEN' }
      return { ok: true, ...(await startSession(created.user)) }
    },

    async login({ email, password }) {
      const found = await repository.findUserByEmail(email)
      const valid = await passwordVerifier.verify(found?.passwordHash ?? null, password)
      if (!found || !valid) return { ok: false, error: 'INVALID_CREDENTIALS' }

      await pruneExpiredTokens(found.user.id)
      return { ok: true, ...(await startSession(found.user)) }
    },

    async refresh(refreshToken) {
      const now = clock()
      const current = await repository.findRefreshTokenByHash(hashRefreshToken(refreshToken))
      if (!current) return { ok: false, error: 'INVALID_REFRESH_TOKEN' }

      if (current.revokedAt !== null) return revokeFamilyOnReuse(current.familyId, now)
      if (current.expiresAt.getTime() <= now.getTime()) {
        return { ok: false, error: 'INVALID_REFRESH_TOKEN' }
      }

      // Conditional revoke: if a concurrent request rotated this token first, this is a reuse.
      if (!(await repository.revokeRefreshToken(current.id, now))) {
        return revokeFamilyOnReuse(current.familyId, now)
      }

      const [accessToken, next] = await Promise.all([
        accessTokens.sign(current.userId),
        issueRefreshToken(current.userId, current.familyId),
      ])
      await repository.markRefreshTokenReplaced(current.id, next.id)
      return { ok: true, accessToken, refreshToken: next.issued }
    },

    async logout(refreshToken) {
      const current = await repository.findRefreshTokenByHash(hashRefreshToken(refreshToken))
      if (current && current.revokedAt === null) {
        await repository.revokeRefreshToken(current.id, clock())
      }
    },

    getUser(userId) {
      return repository.findUserById(userId)
    },
  }
}
