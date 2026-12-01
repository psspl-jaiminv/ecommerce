import { z } from 'zod'

/** Treat empty strings (e.g. `PORT=` in a .env file) as "not set". */
const unsetIfEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema)

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/,
  error: 'must be a postgres:// or postgresql:// connection URL',
})

const positiveInt = (positiveMessage: string) =>
  z.coerce
    .number({ error: 'must be a number' })
    .int({ error: 'must be an integer' })
    .positive({ error: positiveMessage })

const rateLimitMax = z.coerce
  .number({ error: 'must be a number' })
  .int({ error: 'must be an integer' })
  .min(0, { error: 'must be 0 (disabled) or a positive number of requests' })

/** HS256 wants a key of at least 256 bits; 32 characters is the floor, random base64 is recommended. */
export const MIN_JWT_SECRET_LENGTH = 32

const databaseUrl = unsetIfEmpty(z.string({ error: 'is required' }).pipe(postgresUrl))

const envSchema = z
  .object({
    DATABASE_URL: databaseUrl,
    PORT: unsetIfEmpty(
      z.coerce
        .number({ error: 'must be a number' })
        .int({ error: 'must be an integer' })
        .min(1, { error: 'must be between 1 and 65535' })
        .max(65535, { error: 'must be between 1 and 65535' })
        .default(3001),
    ),
    NODE_ENV: unsetIfEmpty(
      z
        .enum(['development', 'test', 'production'], {
          error: 'must be one of development, test, production',
        })
        .default('development'),
    ),
    APP_ORIGIN: unsetIfEmpty(
      z
        .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
        .default('http://localhost:5173'),
    ),
    AUTH_RATE_LIMIT_MAX: unsetIfEmpty(rateLimitMax.default(10)),
    REFRESH_RATE_LIMIT_MAX: unsetIfEmpty(rateLimitMax.default(60)),
    AUTH_RATE_LIMIT_WINDOW_MINUTES: unsetIfEmpty(
      z.coerce
        .number({ error: 'must be a number' })
        .int({ error: 'must be an integer' })
        .positive({ error: 'must be a positive number of minutes' })
        .default(15),
    ),
    JWT_SECRET: unsetIfEmpty(
      z
        .string({ error: 'is required' })
        .min(MIN_JWT_SECRET_LENGTH, {
          error: `must be at least ${MIN_JWT_SECRET_LENGTH} characters`,
        }),
    ),
    JWT_ISSUER: unsetIfEmpty(
      z.string().trim().min(1, { error: 'must not be blank' }).default('ecommerce-api'),
    ),
    JWT_AUDIENCE: unsetIfEmpty(
      z.string().trim().min(1, { error: 'must not be blank' }).default('ecommerce-web'),
    ),
    ACCESS_TOKEN_TTL_SEC: unsetIfEmpty(
      positiveInt('must be a positive number of seconds').default(900),
    ),
    REFRESH_TOKEN_TTL_SEC: unsetIfEmpty(
      positiveInt('must be a positive number of seconds').default(604_800),
    ),
  })
  .refine((env) => env.REFRESH_TOKEN_TTL_SEC > env.ACCESS_TOKEN_TTL_SEC, {
    path: ['REFRESH_TOKEN_TTL_SEC'],
    error: 'must be greater than ACCESS_TOKEN_TTL_SEC',
  })
  .transform((env) => ({
    databaseUrl: env.DATABASE_URL,
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
    appOrigin: env.APP_ORIGIN,
    authRateLimit: toRateLimitConfig(
      env.AUTH_RATE_LIMIT_MAX,
      env.AUTH_RATE_LIMIT_WINDOW_MINUTES,
    ),
    refreshRateLimit: toRateLimitConfig(
      env.REFRESH_RATE_LIMIT_MAX,
      env.AUTH_RATE_LIMIT_WINDOW_MINUTES,
    ),
    jwt: {
      secret: env.JWT_SECRET,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      accessTokenTtlSec: env.ACCESS_TOKEN_TTL_SEC,
      refreshTokenTtlSec: env.REFRESH_TOKEN_TTL_SEC,
    } satisfies JwtConfig,
  }))

/**
 * Signing settings for JWT access tokens and the lifetime of refresh tokens.
 * `secret` must never be logged or sent to clients.
 */
export interface JwtConfig {
  readonly secret: string
  readonly issuer: string
  readonly audience: string
  readonly accessTokenTtlSec: number
  readonly refreshTokenTtlSec: number
}

/** Per-IP request limit for an endpoint (signup and login, or refresh). */
export type RateLimitConfig =
  | { readonly enabled: false }
  | { readonly enabled: true; readonly limit: number; readonly windowMs: number }

function toRateLimitConfig(limit: number, windowMinutes: number): RateLimitConfig {
  return limit === 0
    ? { enabled: false }
    : { enabled: true, limit, windowMs: windowMinutes * 60_000 }
}

export type Config = Readonly<z.output<typeof envSchema>>
export type NodeEnv = Config['nodeEnv']

export class ConfigError extends Error {
  readonly issues: readonly string[]

  constructor(issues: readonly string[]) {
    super(
      `Invalid server configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`,
    )
    this.name = 'ConfigError'
    this.issues = issues
  }
}

type Env = Record<string, string | undefined>

function parseEnv<T extends z.ZodType>(schema: T, env: Env): z.output<T> {
  const result = schema.safeParse(env)
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map(
        (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
      ),
    )
  }
  return result.data
}

/**
 * Parses and validates environment variables into a typed {@link Config}.
 * Throws a {@link ConfigError} listing every invalid variable.
 */
export function loadConfig(env: Env = process.env): Config {
  const config = parseEnv(envSchema, env)
  Object.freeze(config.jwt)
  return Object.freeze(config)
}

const databaseEnvSchema = z
  .object({ DATABASE_URL: databaseUrl })
  .transform((env) => ({ databaseUrl: env.DATABASE_URL }))

export type DatabaseConfig = Readonly<z.output<typeof databaseEnvSchema>>

/**
 * Validates only what database tooling (e.g. `npm run db:migrate`) needs, so it
 * runs without the API's secrets. Throws a {@link ConfigError}.
 */
export function loadDatabaseConfig(env: Env = process.env): DatabaseConfig {
  return Object.freeze(parseEnv(databaseEnvSchema, env))
}
