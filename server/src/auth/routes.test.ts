import type { Express } from 'express'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { testConfig } from '../../test/config.js'
import { createTestDb, describeWithDb, truncateAll } from '../../test/db.js'
import {
  createFakeAuthRepository,
  createFakeClock,
  fakePasswordHasher,
  type FakeAuthRepository,
  type FakeClock,
} from '../../test/fakes.js'
import { createApp } from '../app.js'
import type { Db } from '../db/pool.js'
import type { Logger } from '../logger.js'
import { hashRefreshToken } from './tokens.js'

const APP_ORIGIN = 'http://localhost:5173'
const ACCESS_TTL_MS = 900_000
/** Never queried: every auth query goes to the injected repository. */
const unusedDb: Db = { query: () => Promise.reject(new Error('unexpected database query')) }
const ada = { email: 'ada@example.com', password: 'correct horse battery' }

interface Harness {
  readonly app: Express
  readonly repository: FakeAuthRepository
  readonly time: FakeClock
  readonly logger: Logger
}

function buildApp(env: Record<string, string> = {}): Harness {
  const repository = createFakeAuthRepository()
  const time = createFakeClock(new Date())
  const logger: Logger = { info: vi.fn(), error: vi.fn() }
  const app = createApp({
    db: unusedDb,
    config: testConfig({ APP_ORIGIN, AUTH_RATE_LIMIT_MAX: '0', REFRESH_RATE_LIMIT_MAX: '0', ...env }),
    logger,
    clock: time.clock,
    passwordHasher: fakePasswordHasher,
    authRepository: repository,
  })
  return { app, repository, time, logger }
}

function setCookies(res: request.Response): string[] {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  return header === undefined ? [] : Array.isArray(header) ? header : [header]
}

function rtCookie(res: request.Response): string | undefined {
  return setCookies(res).find((cookie) => cookie.startsWith('rt='))
}

function rtValue(res: request.Response): string {
  const value = rtCookie(res)?.split(';', 1)[0]?.slice('rt='.length)
  if (!value) throw new Error('response did not set an rt cookie')
  return value
}

function client(app: Express) {
  return {
    signup: (body: object = ada) => request(app).post('/api/auth/signup').send(body),
    login: (body: object = ada) => request(app).post('/api/auth/login').send(body),
    refresh: (rt?: string, { fetchHeader = true } = {}) => {
      let req = request(app).post('/api/auth/refresh').set('Content-Type', 'application/json')
      if (fetchHeader) req = req.set('X-Requested-With', 'fetch')
      return rt === undefined ? req : req.set('Cookie', `rt=${rt}`)
    },
    logout: (rt?: string, { fetchHeader = true } = {}) => {
      let req = request(app).post('/api/auth/logout').set('Content-Type', 'application/json')
      if (fetchHeader) req = req.set('X-Requested-With', 'fetch')
      return rt === undefined ? req : req.set('Cookie', `rt=${rt}`)
    },
    me: (authorization?: string) => {
      const req = request(app).get('/api/auth/me')
      return authorization === undefined ? req : req.set('Authorization', authorization)
    },
  }
}

const unauthenticatedBody = {
  error: { code: 'UNAUTHENTICATED', message: 'Authentication required' },
}
const sessionExpiredBody = {
  error: { code: 'UNAUTHENTICATED', message: 'Your session has expired, please log in again' },
}

describe('POST /api/auth/signup', () => {
  it('returns 201 with the user and an access token, and sets the rt cookie', async () => {
    const { app } = buildApp()

    const res = await client(app).signup()

    expect(res.status).toBe(201)
    expect(res.body).toEqual({
      user: { id: expect.any(String), email: 'ada@example.com', createdAt: expect.any(String) },
      accessToken: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/),
    })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('sets an httpOnly, SameSite=Strict cookie scoped to /api/auth for the refresh TTL', async () => {
    const res = await client(buildApp().app).signup()

    const cookie = rtCookie(res)
    expect(cookie).toMatch(/^rt=[A-Za-z0-9_-]{43};/)
    expect(cookie).toMatch(/; Max-Age=604800;/)
    expect(cookie).toMatch(/; Path=\/api\/auth;/)
    expect(cookie).toMatch(/; HttpOnly/)
    expect(cookie).toMatch(/; SameSite=Strict/)
    expect(cookie).not.toMatch(/; Secure/)
  })

  it('marks the cookie Secure in production', async () => {
    const res = await client(buildApp({ NODE_ENV: 'production' }).app).signup()

    expect(rtCookie(res)).toMatch(/; Secure/)
  })

  it('normalises the email', async () => {
    const res = await client(buildApp().app).signup({ ...ada, email: '  Ada@Example.COM ' })

    expect(res.body.user.email).toBe('ada@example.com')
  })

  it('returns 409 EMAIL_TAKEN for an existing email in any letter case', async () => {
    const { app } = buildApp()
    await client(app).signup()

    const res = await client(app).signup({ ...ada, email: 'ADA@example.com' })

    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' },
    })
    expect(rtCookie(res)).toBeUndefined()
  })

  it.each([
    ['an invalid email', { email: 'not-an-email', password: ada.password }, 'email'],
    ['a short password', { email: ada.email, password: 'short' }, 'password'],
    ['a missing password', { email: ada.email }, 'password'],
    ['a too long password', { email: ada.email, password: 'x'.repeat(129) }, 'password'],
  ])('returns 400 VALIDATION_ERROR for %s', async (_name, body, field) => {
    const { app, repository } = buildApp()

    const res = await client(app).signup(body)

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
    expect(Object.keys(res.body.error.fields)).toEqual([field])
    expect(repository.users()).toHaveLength(0)
  })

  it('rejects a body that is not a JSON object', async () => {
    const res = await request(buildApp().app)
      .post('/api/auth/signup')
      .set('Content-Type', 'application/json')
      .send('[]')

    expect(res.status).toBe(400)
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object',
    })
  })

  it('accepts exactly 8 characters and never echoes the password', async () => {
    const res = await client(buildApp().app).signup({ ...ada, password: '12345678' })

    expect(res.status).toBe(201)
    expect(res.text).not.toContain('12345678')
  })
})

describe('POST /api/auth/login', () => {
  it('returns 200 with the user and an access token, and sets the rt cookie', async () => {
    const { app } = buildApp()
    const signup = await client(app).signup()

    const res = await client(app).login({ ...ada, email: 'ADA@example.com' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ user: signup.body.user, accessToken: expect.any(String) })
    expect(rtValue(res)).not.toBe(rtValue(signup))
  })

  it('returns an identical 401 for a wrong password and an unknown email', async () => {
    const { app } = buildApp()
    await client(app).signup()

    const wrongPassword = await client(app).login({ ...ada, password: 'wrong horse battery' })
    const unknownEmail = await client(app).login({ ...ada, email: 'bob@example.com' })

    expect(wrongPassword.status).toBe(401)
    expect(wrongPassword.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    })
    expect(unknownEmail.status).toBe(401)
    expect(unknownEmail.body).toEqual(wrongPassword.body)
    expect(rtCookie(wrongPassword)).toBeUndefined()
    expect(rtCookie(unknownEmail)).toBeUndefined()
  })

  it('returns 400 VALIDATION_ERROR for a missing password', async () => {
    const res = await client(buildApp().app).login({ email: ada.email })

    expect(res.status).toBe(400)
    expect(res.body.error.fields).toHaveProperty('password')
  })
})

describe('GET /api/auth/me', () => {
  it('returns the user for a valid Bearer token', async () => {
    const { app } = buildApp()
    const signup = await client(app).signup()

    const res = await client(app).me(`Bearer ${signup.body.accessToken}`)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ user: signup.body.user })
    expect(Object.keys(res.body.user).sort()).toEqual(['createdAt', 'email', 'id'])
  })

  it('returns 401 without a token', async () => {
    const res = await client(buildApp().app).me()

    expect(res.status).toBe(401)
    expect(res.body).toEqual(unauthenticatedBody)
    expect(res.headers['www-authenticate']).toBe('Bearer')
  })

  it.each(['Basic abc', 'Bearer', 'Bearer ', 'bearer x.y.z'])(
    'returns 401 for a malformed header %j',
    async (header) => {
      expect((await client(buildApp().app).me(header)).status).toBe(401)
    },
  )

  it('returns 401 for an expired token', async () => {
    const { app, time } = buildApp()
    const { accessToken } = (await client(app).signup()).body

    time.advanceBy(ACCESS_TTL_MS)
    const res = await client(app).me(`Bearer ${accessToken}`)

    expect(res.status).toBe(401)
    expect(res.body).toEqual(unauthenticatedBody)
  })

  it('returns 401 for a tampered token', async () => {
    const { app } = buildApp()
    const { accessToken } = (await client(app).signup()).body
    const [header, payload, signature] = (accessToken as string).split('.')
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as object
    const forged = Buffer.from(JSON.stringify({ ...claims, exp: 9_999_999_999 })).toString('base64url')

    const res = await client(app).me(`Bearer ${header}.${forged}.${signature}`)

    expect(res.status).toBe(401)
    expect(res.body).toEqual(unauthenticatedBody)
  })

  it('returns 401 for a token signed with another secret', async () => {
    const other = buildApp({ JWT_SECRET: 'some-other-secret-that-is-long-enough' })
    const { accessToken } = (await client(other.app).signup()).body

    expect((await client(buildApp().app).me(`Bearer ${accessToken}`)).status).toBe(401)
  })

  it('returns 401 when the account no longer exists', async () => {
    const issuer = buildApp()
    const { accessToken } = (await client(issuer.app).signup()).body
    // Same secret, but a repository without that user.
    const res = await client(buildApp().app).me(`Bearer ${accessToken}`)

    expect(res.status).toBe(401)
  })
})

describe('POST /api/auth/refresh', () => {
  it('returns a new access token and rotates the cookie', async () => {
    const { app, time } = buildApp()
    const signup = await client(app).signup()
    time.advanceBy(1_000)

    const res = await client(app).refresh(rtValue(signup))

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ accessToken: expect.any(String) })
    expect(res.body.accessToken).not.toBe(signup.body.accessToken)
    expect(rtValue(res)).not.toBe(rtValue(signup))
    expect(rtCookie(res)).toMatch(/; Path=\/api\/auth;.*HttpOnly.*SameSite=Strict/)
    expect((await client(app).me(`Bearer ${res.body.accessToken}`)).body.user).toEqual(
      signup.body.user,
    )
  })

  it('rejects the previous token afterwards and revokes the whole family on reuse', async () => {
    const { app, repository } = buildApp()
    const original = rtValue(await client(app).signup())
    const rotated = rtValue(await client(app).refresh(original))

    const reuse = await client(app).refresh(original)

    expect(reuse.status).toBe(401)
    expect(reuse.body).toEqual(sessionExpiredBody)
    expect(repository.tokens().every((t) => t.revokedAt !== null)).toBe(true)
    // The legitimate holder of the newest token is logged out too.
    expect((await client(app).refresh(rotated)).status).toBe(401)
  })

  it('revokes only the reused family, leaving other logins active', async () => {
    const { app } = buildApp()
    const original = rtValue(await client(app).signup())
    const otherLogin = rtValue(await client(app).login())
    await client(app).refresh(original)

    expect((await client(app).refresh(original)).status).toBe(401)

    expect((await client(app).refresh(otherLogin)).status).toBe(200)
  })

  it('returns 401 and clears the cookie without a cookie or with an unknown token', async () => {
    const { app } = buildApp()

    for (const res of [await client(app).refresh(), await client(app).refresh('unknown')]) {
      expect(res.status).toBe(401)
      expect(res.body).toEqual(sessionExpiredBody)
      expect(rtCookie(res)).toMatch(/^rt=;.*Path=\/api\/auth/)
    }
  })

  it('returns 401 for an expired refresh token', async () => {
    const { app, time } = buildApp()
    const rt = rtValue(await client(app).signup())

    time.advanceBy(604_800_000)

    expect((await client(app).refresh(rt)).status).toBe(401)
  })

  it('returns 403 without the X-Requested-With: fetch header, leaving the token usable', async () => {
    const { app } = buildApp()
    const rt = rtValue(await client(app).signup())

    const res = await client(app).refresh(rt, { fetchHeader: false })
    const wrongValue = await client(app)
      .refresh(rt, { fetchHeader: false })
      .set('X-Requested-With', 'XMLHttpRequest')

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('CSRF_REJECTED')
    expect(wrongValue.status).toBe(403)
    expect((await client(app).refresh(rt)).status).toBe(200)
  })
})

describe('POST /api/auth/logout', () => {
  it('returns 204, revokes the token and clears the cookie', async () => {
    const { app, repository } = buildApp()
    const rt = rtValue(await client(app).signup())

    const res = await client(app).logout(rt)

    expect(res.status).toBe(204)
    expect(rtCookie(res)).toMatch(/^rt=;.*Path=\/api\/auth;.*Expires=Thu, 01 Jan 1970/)
    expect(repository.tokens()[0]?.revokedAt).not.toBeNull()
    expect((await client(app).refresh(rt)).status).toBe(401)
  })

  it('is idempotent and works without a cookie', async () => {
    const { app } = buildApp()

    expect((await client(app).logout()).status).toBe(204)
    expect((await client(app).logout('unknown')).status).toBe(204)
  })

  it('returns 403 without the X-Requested-With: fetch header, leaving the token active', async () => {
    const { app, repository } = buildApp()
    const rt = rtValue(await client(app).signup())

    const res = await client(app).logout(rt, { fetchHeader: false })

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('CSRF_REJECTED')
    expect(repository.tokens()[0]?.revokedAt).toBeNull()
  })
})

describe('rate limiting', () => {
  it('returns 429 once the login limit is exceeded', async () => {
    const { app } = buildApp({ AUTH_RATE_LIMIT_MAX: '2' })

    await client(app).login()
    await client(app).login()
    const res = await client(app).login()

    expect(res.status).toBe(429)
    expect(res.body.error.code).toBe('RATE_LIMITED')
    expect(res.headers['retry-after']).toBeDefined()
  })

  it('limits signup separately from login', async () => {
    const { app } = buildApp({ AUTH_RATE_LIMIT_MAX: '1' })

    await client(app).login()

    expect((await client(app).signup()).status).toBe(201)
    expect((await client(app).signup({ ...ada, email: 'bob@example.com' })).status).toBe(429)
  })

  it('applies the refresh limit to refresh only', async () => {
    const { app } = buildApp({ REFRESH_RATE_LIMIT_MAX: '1' })

    await client(app).refresh()

    expect((await client(app).refresh()).status).toBe(429)
    expect((await client(app).login()).status).toBe(401)
  })

  it('defaults to 10 signups and logins and 60 refreshes per window', async () => {
    const { app } = buildApp({ AUTH_RATE_LIMIT_MAX: '', REFRESH_RATE_LIMIT_MAX: '' })

    const login = await client(app).login()
    const refresh = await client(app).refresh()

    expect(login.headers['ratelimit-policy']).toMatch(/; q=10; w=900;/)
    expect(refresh.headers['ratelimit-policy']).toMatch(/; q=60; w=900;/)
  })
})

describe('secrets never leak', () => {
  it('keeps password hashes and raw refresh tokens out of responses, storage and logs', async () => {
    const { app, repository, logger } = buildApp()
    const signup = await client(app).signup()
    const login = await client(app).login()
    const refresh = await client(app).refresh(rtValue(login))
    const me = await client(app).me(`Bearer ${signup.body.accessToken}`)
    const passwordHash = repository.users()[0]?.passwordHash ?? ''

    for (const res of [signup, login, refresh, me]) {
      expect(res.text).not.toContain(passwordHash)
      expect(res.text).not.toMatch(/password/i)
    }
    const rawTokens = [rtValue(signup), rtValue(login), rtValue(refresh)]
    expect(repository.tokens().map((t) => t.tokenHash).sort()).toEqual(
      rawTokens.map((t) => hashRefreshToken(t).toString('hex')).sort(),
    )
    const logs = JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.error).mock.calls])
    for (const secret of [...rawTokens, ada.password, signup.body.accessToken as string]) {
      expect(logs).not.toContain(secret)
    }
  })
})

const { db, pool } = createTestDb()

afterAll(async () => {
  await pool.end()
})

describeWithDb('auth API against the test database', () => {
  const app = createApp({
    db,
    config: testConfig({ APP_ORIGIN, AUTH_RATE_LIMIT_MAX: '0', REFRESH_RATE_LIMIT_MAX: '0' }),
    logger: { info: vi.fn(), error: vi.fn() },
    passwordHasher: fakePasswordHasher,
  })
  const api = client(app)

  beforeEach(async () => {
    await truncateAll(db)
  })

  it('runs signup, me, refresh with reuse detection and logout end to end', async () => {
    const signup = await api.signup()
    expect(signup.status).toBe(201)
    expect((await api.signup({ ...ada, email: 'ADA@EXAMPLE.COM' })).status).toBe(409)
    expect((await api.me(`Bearer ${signup.body.accessToken}`)).body).toEqual({ user: signup.body.user })

    const login = await api.login()
    expect(login.status).toBe(200)

    const rotated = await api.refresh(rtValue(signup))
    expect(rotated.status).toBe(200)
    expect((await api.refresh(rtValue(signup))).status).toBe(401)
    expect((await api.refresh(rtValue(rotated))).status).toBe(401)

    // The login's family is unaffected; logging out revokes it.
    expect((await api.logout(rtValue(login))).status).toBe(204)
    expect((await api.refresh(rtValue(login))).status).toBe(401)

    const { rows } = await db.query<{ active: string }>(
      `SELECT count(*) FILTER (WHERE revoked_at IS NULL) AS active FROM refresh_tokens`,
    )
    expect(rows[0]?.active).toBe('0')
  })
})
