import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig, loadDatabaseConfig } from './config.js'

const DATABASE_URL = 'postgres://app:app@localhost:5432/app'
const JWT_SECRET = 'a'.repeat(32)
/** The variables without a default. */
const required = { DATABASE_URL, JWT_SECRET }

function configErrorFor(env: Record<string, string>): ConfigError {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return err
    throw err
  }
  throw new Error('expected loadConfig to throw a ConfigError')
}

describe('loadConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(loadConfig(required)).toEqual({
      databaseUrl: DATABASE_URL,
      port: 3001,
      nodeEnv: 'development',
      appOrigin: 'http://localhost:5173',
      authRateLimit: { enabled: true, limit: 10, windowMs: 15 * 60_000 },
      refreshRateLimit: { enabled: true, limit: 60, windowMs: 15 * 60_000 },
      jwt: {
        secret: JWT_SECRET,
        issuer: 'ecommerce-api',
        audience: 'ecommerce-web',
        accessTokenTtlSec: 900,
        refreshTokenTtlSec: 604_800,
      },
    })
  })

  it('parses explicit values', () => {
    const config = loadConfig({
      ...required,
      PORT: '8080',
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://shop.example.com',
      AUTH_RATE_LIMIT_MAX: '5',
      REFRESH_RATE_LIMIT_MAX: '20',
      AUTH_RATE_LIMIT_WINDOW_MINUTES: '1',
      JWT_ISSUER: 'shop.example.com',
      JWT_AUDIENCE: 'shop-web',
      ACCESS_TOKEN_TTL_SEC: '300',
      REFRESH_TOKEN_TTL_SEC: '86400',
    })

    expect(config).toMatchObject({
      port: 8080,
      nodeEnv: 'production',
      appOrigin: 'https://shop.example.com',
      authRateLimit: { enabled: true, limit: 5, windowMs: 60_000 },
      refreshRateLimit: { enabled: true, limit: 20, windowMs: 60_000 },
      jwt: {
        issuer: 'shop.example.com',
        audience: 'shop-web',
        accessTokenTtlSec: 300, refreshTokenTtlSec: 86_400,
      },
    })
  })

  it('disables a rate limit when its maximum is 0', () => {
    const config = loadConfig({ ...required, AUTH_RATE_LIMIT_MAX: '0', REFRESH_RATE_LIMIT_MAX: '0' })
    expect(config.authRateLimit).toEqual({ enabled: false })
    expect(config.refreshRateLimit).toEqual({ enabled: false })
  })

  it('ignores the retired SESSION_TTL_DAYS variable', () => {
    expect(loadConfig({ ...required, SESSION_TTL_DAYS: '7' })).not.toHaveProperty('sessionTtlDays')
  })

  it('treats empty strings as unset', () => {
    expect(
      loadConfig({ ...required, PORT: '', JWT_AUDIENCE: '', ACCESS_TOKEN_TTL_SEC: '' }),
    ).toMatchObject({
      port: 3001,
      jwt: { audience: 'ecommerce-web', accessTokenTtlSec: 900 },
    })
  })

  it('returns a deeply frozen object', () => {
    const config = loadConfig(required)
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.jwt)).toBe(true)
  })

  it('fails with a readable error when DATABASE_URL is missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError)
    expect(() => loadConfig({ JWT_SECRET })).toThrow(/DATABASE_URL: is required/)
  })

  it.each([
    ['missing', {}],
    ['empty', { JWT_SECRET: '' }],
  ])('fails when JWT_SECRET is %s', (_, env) => {
    expect(configErrorFor({ DATABASE_URL, ...env }).issues).toEqual(['JWT_SECRET: is required'])
  })

  it('rejects a JWT_SECRET shorter than 32 characters', () => {
    expect(configErrorFor({ DATABASE_URL, JWT_SECRET: 'a'.repeat(31) }).issues).toEqual([
      'JWT_SECRET: must be at least 32 characters',
    ])
  })

  it('never includes the secret in the error message', () => {
    const secret = 'short-but-sensitive'
    expect(configErrorFor({ DATABASE_URL, JWT_SECRET: secret }).message).not.toContain(secret)
  })

  it('rejects a refresh token lifetime that is not longer than the access token lifetime', () => {
    expect(
      configErrorFor({ ...required, ACCESS_TOKEN_TTL_SEC: '900', REFRESH_TOKEN_TTL_SEC: '900' })
        .issues,
    ).toEqual(['REFRESH_TOKEN_TTL_SEC: must be greater than ACCESS_TOKEN_TTL_SEC'])
  })

  it('reports every invalid variable at once', () => {
    let error: unknown
    try {
      loadConfig({
        DATABASE_URL: 'mysql://localhost/app',
        JWT_SECRET: 'too-short',
        JWT_ISSUER: '  ',
        JWT_AUDIENCE: '  ',
        ACCESS_TOKEN_TTL_SEC: '0',
        REFRESH_TOKEN_TTL_SEC: 'soon',
        PORT: '70000',
        NODE_ENV: 'staging',
        APP_ORIGIN: 'not a url',
        AUTH_RATE_LIMIT_MAX: '-1',
        REFRESH_RATE_LIMIT_MAX: '1.5',
        AUTH_RATE_LIMIT_WINDOW_MINUTES: '0',
      })
    } catch (err) {
      error = err
    }

    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).issues).toEqual([
      'DATABASE_URL: must be a postgres:// or postgresql:// connection URL',
      'PORT: must be between 1 and 65535',
      'NODE_ENV: must be one of development, test, production',
      'APP_ORIGIN: must be an http(s) URL',
      'AUTH_RATE_LIMIT_MAX: must be 0 (disabled) or a positive number of requests',
      'REFRESH_RATE_LIMIT_MAX: must be an integer',
      'AUTH_RATE_LIMIT_WINDOW_MINUTES: must be a positive number of minutes',
      'JWT_SECRET: must be at least 32 characters',
      'JWT_ISSUER: must not be blank',
      'JWT_AUDIENCE: must not be blank',
      'ACCESS_TOKEN_TTL_SEC: must be a positive number of seconds',
      'REFRESH_TOKEN_TTL_SEC: must be a number',
    ])
  })
})

describe('loadDatabaseConfig', () => {
  it('needs only DATABASE_URL, so database tooling runs without the API secrets', () => {
    expect(loadDatabaseConfig({ DATABASE_URL })).toEqual({ databaseUrl: DATABASE_URL })
  })

  it('fails with a ConfigError when DATABASE_URL is missing or invalid', () => {
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL: is required/)
    expect(() => loadDatabaseConfig({ DATABASE_URL: 'http://x' })).toThrow(ConfigError)
  })
})
