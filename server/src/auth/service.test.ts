import { describe, expect, it, vi } from 'vitest'
import { TEST_JWT_SECRET } from '../../test/config.js'
import { createFakeAuthRepository, createFakeClock, fakePasswordHasher } from '../../test/fakes.js'
import type { Logger } from '../logger.js'
import { createPasswordVerifier } from './passwords.js'
import { createAuthService } from './service.js'
import { createAccessTokens, hashRefreshToken } from './tokens.js'

const REFRESH_TTL_SEC = 7 * 24 * 3600
const credentials = { email: 'ada@example.com', password: 'correct horse' }

function setup() {
  const time = createFakeClock()
  const repository = createFakeAuthRepository()
  const logger: Logger = { info: vi.fn(), error: vi.fn() }
  const accessTokens = createAccessTokens({
    jwt: {
      secret: TEST_JWT_SECRET,
      issuer: 'test',
      audience: 'test-web',
      accessTokenTtlSec: 900,
    },
    clock: time.clock,
  })
  const service = createAuthService({
    repository,
    passwordHasher: fakePasswordHasher,
    passwordVerifier: createPasswordVerifier(fakePasswordHasher),
    accessTokens,
    refreshTokenTtlSec: REFRESH_TTL_SEC,
    clock: time.clock,
    logger,
  })
  return { time, repository, logger, accessTokens, service }
}

async function signedUp() {
  const ctx = setup()
  const result = await ctx.service.signup(credentials)
  if (!result.ok) throw new Error('signup failed')
  return { ...ctx, session: result }
}

describe('auth service: signup and login', () => {
  it('signs up with a hashed password and starts a session', async () => {
    const { repository, accessTokens, time, session } = await signedUp()

    expect(session.user).toEqual({ id: expect.any(String), email: 'ada@example.com', createdAt: expect.any(Date) })
    expect(repository.users()[0]?.passwordHash).toBe('fake-hash:correct horse')
    expect(await accessTokens.verify(session.accessToken)).toEqual({ ok: true, userId: session.user.id })
    expect(session.refreshToken.expiresAt).toEqual(new Date(time.clock().getTime() + REFRESH_TTL_SEC * 1000))
  })

  it('stores only the SHA-256 of the refresh token', async () => {
    const { repository, session } = await signedUp()

    const [stored] = repository.tokens()
    expect(stored?.tokenHash).toBe(hashRefreshToken(session.refreshToken.token).toString('hex'))
    expect(JSON.stringify(repository.tokens())).not.toContain(session.refreshToken.token)
  })

  it('reports a taken email', async () => {
    const { service } = await signedUp()

    expect(await service.signup(credentials)).toEqual({ ok: false, error: 'EMAIL_TAKEN' })
  })

  it('logs in with the right password, in a new token family', async () => {
    const { service, repository, session } = await signedUp()

    const result = await service.login(credentials)

    expect(result.ok && result.user).toEqual(session.user)
    const families = new Set(repository.tokens().map((t) => t.familyId))
    expect(families.size).toBe(2)
  })

  it('fails identically for a wrong password and an unknown email', async () => {
    const { service } = await signedUp()

    const wrongPassword = await service.login({ ...credentials, password: 'wrong horse' })
    const unknownEmail = await service.login({ ...credentials, email: 'bob@example.com' })

    expect(wrongPassword).toEqual({ ok: false, error: 'INVALID_CREDENTIALS' })
    expect(unknownEmail).toEqual(wrongPassword)
  })

  it('prunes the user’s expired refresh tokens on login, and tolerates a pruning failure', async () => {
    const { service, repository, time, logger } = await signedUp()
    time.advanceBy(REFRESH_TTL_SEC * 1000)

    await service.login(credentials)
    expect(repository.tokens()).toHaveLength(1)

    vi.spyOn(repository, 'deleteExpiredRefreshTokens').mockRejectedValueOnce(new Error('db down'))
    expect((await service.login(credentials)).ok).toBe(true)
    expect(logger.error).toHaveBeenCalledWith('Failed to delete expired refresh tokens', expect.any(Error))
  })
})

describe('auth service: refresh rotation', () => {
  it('rotates: revokes the presented token and issues a new one in the same family', async () => {
    const { service, repository, accessTokens, session } = await signedUp()

    const rotated = await service.refresh(session.refreshToken.token)

    if (!rotated.ok) throw new Error('refresh failed')
    expect(await accessTokens.verify(rotated.accessToken)).toEqual({ ok: true, userId: session.user.id })
    expect(rotated.refreshToken.token).not.toBe(session.refreshToken.token)
    const [old, next] = repository.tokens()
    expect(old?.revokedAt).not.toBeNull()
    expect(old?.replacedBy).toBe(next?.id)
    expect(next).toMatchObject({ familyId: old?.familyId, revokedAt: null })
  })

  it('treats a rotated token presented again as reuse and revokes the whole family', async () => {
    const { service, repository, logger, session } = await signedUp()
    const rotated = await service.refresh(session.refreshToken.token)
    if (!rotated.ok) throw new Error('refresh failed')

    expect(await service.refresh(session.refreshToken.token)).toEqual({
      ok: false,
      error: 'REFRESH_TOKEN_REUSED',
    })
    expect(repository.tokens().every((t) => t.revokedAt !== null)).toBe(true)
    expect(await service.refresh(rotated.refreshToken.token)).toEqual({
      ok: false,
      error: 'REFRESH_TOKEN_REUSED',
    })
    const loggedText = JSON.stringify(vi.mocked(logger.info).mock.calls)
    expect(loggedText).not.toContain(session.refreshToken.token)
  })

  it('leaves other families (other devices) alone on reuse', async () => {
    const { service, session } = await signedUp()
    const otherDevice = await service.login(credentials)
    if (!otherDevice.ok) throw new Error('login failed')

    await service.refresh(session.refreshToken.token)
    await service.refresh(session.refreshToken.token)

    expect((await service.refresh(otherDevice.refreshToken.token)).ok).toBe(true)
  })

  it('treats losing a concurrent rotation as reuse', async () => {
    const { service, repository, session } = await signedUp()
    // Another request revokes the token between our lookup and our revoke.
    vi.spyOn(repository, 'revokeRefreshToken').mockResolvedValueOnce(false)

    expect(await service.refresh(session.refreshToken.token)).toEqual({
      ok: false,
      error: 'REFRESH_TOKEN_REUSED',
    })
    expect(repository.tokens()).toHaveLength(1)
    expect(repository.tokens()[0]?.revokedAt).not.toBeNull()
  })

  it('rejects unknown and expired tokens without revoking anything', async () => {
    const { service, repository, time, session } = await signedUp()

    expect(await service.refresh('unknown')).toEqual({ ok: false, error: 'INVALID_REFRESH_TOKEN' })

    time.advanceBy(REFRESH_TTL_SEC * 1000)
    expect(await service.refresh(session.refreshToken.token)).toEqual({
      ok: false,
      error: 'INVALID_REFRESH_TOKEN',
    })
    expect(repository.tokens()[0]?.revokedAt).toBeNull()
  })
})

describe('auth service: logout and getUser', () => {
  it('revokes the token so it can no longer refresh', async () => {
    const { service, repository, session } = await signedUp()

    await service.logout(session.refreshToken.token)

    expect(repository.tokens()[0]?.revokedAt).not.toBeNull()
    expect((await service.refresh(session.refreshToken.token)).ok).toBe(false)
  })

  it('ignores unknown and already revoked tokens', async () => {
    const { service, session } = await signedUp()
    await service.logout(session.refreshToken.token)

    await expect(service.logout(session.refreshToken.token)).resolves.toBeUndefined()
    await expect(service.logout('unknown')).resolves.toBeUndefined()
  })

  it('returns the public user, or null', async () => {
    const { service, session } = await signedUp()

    expect(await service.getUser(session.user.id)).toEqual(session.user)
    expect(await service.getUser('00000000-0000-0000-0000-000000000000')).toBeNull()
  })
})
