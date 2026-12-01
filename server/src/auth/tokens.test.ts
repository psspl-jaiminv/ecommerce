import { SignJWT, UnsecuredJWT, decodeJwt, decodeProtectedHeader } from 'jose'
import { describe, expect, it } from 'vitest'
import { TEST_JWT_SECRET } from '../../test/config.js'
import { createFakeClock } from '../../test/fakes.js'
import { createAccessTokens, generateRefreshToken, hashRefreshToken } from './tokens.js'

const jwt = {
  secret: TEST_JWT_SECRET,
  issuer: 'ecommerce-api',
  audience: 'ecommerce-web',
  accessTokenTtlSec: 900,
}
const USER_ID = '6f1c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const key = new TextEncoder().encode(TEST_JWT_SECRET)

function setup() {
  const time = createFakeClock(new Date('2026-06-01T12:00:00Z'))
  return { time, tokens: createAccessTokens({ jwt, clock: time.clock }) }
}

describe('access tokens', () => {
  it('signs an HS256 JWT with sub, iat, exp, iss and aud from the injected clock', async () => {
    const { tokens } = setup()

    const token = await tokens.sign(USER_ID)

    expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256', typ: 'JWT' })
    const iat = Date.parse('2026-06-01T12:00:00Z') / 1000
    expect(decodeJwt(token)).toEqual({
      sub: USER_ID,
      iat,
      exp: iat + 900,
      iss: 'ecommerce-api',
      aud: 'ecommerce-web',
    })
  })

  it('verifies its own tokens', async () => {
    const { tokens } = setup()

    expect(await tokens.verify(await tokens.sign(USER_ID))).toEqual({ ok: true, userId: USER_ID })
  })

  it('rejects a token once it has expired', async () => {
    const { time, tokens } = setup()
    const token = await tokens.sign(USER_ID)

    time.advanceBy(899_000)
    expect((await tokens.verify(token)).ok).toBe(true)

    time.advanceBy(1_000)
    expect(await tokens.verify(token)).toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects tampered tokens', async () => {
    const { tokens } = setup()
    const [header, , signature] = (await tokens.sign(USER_ID)).split('.')
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...decodeJwt(await tokens.sign(USER_ID)), sub: 'someone-else' }),
    ).toString('base64url')

    expect(await tokens.verify(`${header}.${forgedPayload}.${signature}`)).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  it.each([
    ['garbage', 'not-a-jwt'],
    ['empty', ''],
  ])('rejects %s input', async (_name, token) => {
    expect(await setup().tokens.verify(token)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('rejects tokens signed with another secret', async () => {
    const other = createAccessTokens({
      jwt: { ...jwt, secret: 'another-secret-that-is-long-enough-000' },
      clock: setup().time.clock,
    })

    expect(await setup().tokens.verify(await other.sign(USER_ID))).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  it.each([
    ['issuer', { ...jwt, issuer: 'someone-else' }],
    ['audience', { ...jwt, audience: 'another-app' }],
  ])('rejects tokens with a foreign %s', async (_name, foreign) => {
    const { time, tokens } = setup()
    const token = await createAccessTokens({ jwt: foreign, clock: time.clock }).sign(USER_ID)

    expect(await tokens.verify(token)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('rejects unsigned ("alg: none") tokens', async () => {
    const { tokens } = setup()
    const unsigned = new UnsecuredJWT({ sub: USER_ID })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setIssuer(jwt.issuer)
      .setAudience(jwt.audience)
      .encode()

    expect(await tokens.verify(unsigned)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('rejects tokens without a subject', async () => {
    const { tokens } = setup()
    const noSub = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(Date.parse('2026-06-01T12:00:00Z') / 1000)
      .setExpirationTime(Date.parse('2026-06-01T12:10:00Z') / 1000)
      .setIssuer(jwt.issuer)
      .setAudience(jwt.audience)
      .sign(key)

    expect(await tokens.verify(noSub)).toEqual({ ok: false, reason: 'invalid' })
  })
})

describe('refresh tokens', () => {
  it('are 32 random bytes in base64url', () => {
    const token = generateRefreshToken()

    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(generateRefreshToken()).not.toBe(token)
  })

  it('hash to a deterministic SHA-256 digest', () => {
    expect(hashRefreshToken('abc').toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
