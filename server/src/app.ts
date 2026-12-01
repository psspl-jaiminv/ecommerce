import cookieParser from 'cookie-parser'
import express, { type Express } from 'express'
import {
  createArgon2PasswordHasher,
  createPasswordVerifier,
  type PasswordHasher,
} from './auth/passwords.js'
import { createRefreshCookie } from './auth/refreshCookie.js'
import { createAuthRepository, type AuthRepository } from './auth/repository.js'
import { createAuthRouter } from './auth/routes.js'
import { createAuthService } from './auth/service.js'
import { createAccessTokens } from './auth/tokens.js'
import { systemClock, type Clock } from './clock.js'
import type { Config } from './config.js'
import type { Db } from './db/pool.js'
import { createErrorHandler, notFoundHandler } from './http/errors.js'
import { createCsrfGuard } from './http/middleware/csrfGuard.js'
import { createRateLimiter } from './http/middleware/rateLimit.js'
import { createRequireAuth } from './http/middleware/requireAuth.js'
import type { Logger } from './logger.js'
import { createHealthRouter } from './routes/health.js'

export interface AppDeps {
  readonly db: Db
  readonly config: Config
  /** Defaults to `console`. */
  readonly logger?: Logger
  /** Defaults to the system clock. */
  readonly clock?: Clock
  /** Defaults to argon2id. */
  readonly passwordHasher?: PasswordHasher
  /** Defaults to the Postgres repository on `db`; inject a fake to test without a database. */
  readonly authRepository?: AuthRepository
}

export function createApp({
  db,
  config,
  logger = console,
  clock = systemClock,
  passwordHasher = createArgon2PasswordHasher(),
  authRepository = createAuthRepository(db),
}: AppDeps): Express {
  const app = express()

  const accessTokens = createAccessTokens({ jwt: config.jwt, clock })
  const auth = createAuthService({
    repository: authRepository,
    passwordHasher,
    passwordVerifier: createPasswordVerifier(passwordHasher),
    accessTokens,
    refreshTokenTtlSec: config.jwt.refreshTokenTtlSec,
    clock,
    logger,
  })

  app.disable('x-powered-by')
  // Before body parsing, so rejected requests are not parsed at all.
  app.use(createCsrfGuard(config))
  app.use(express.json({ limit: '10kb' }))
  app.use(cookieParser())

  app.use('/api', createHealthRouter(db))
  app.use(
    '/api/auth',
    createAuthRouter({
      auth,
      refreshCookie: createRefreshCookie(config),
      requireAuth: createRequireAuth({ accessTokens }),
      signupRateLimiter: createRateLimiter(config.authRateLimit),
      loginRateLimiter: createRateLimiter(config.authRateLimit),
      refreshRateLimiter: createRateLimiter(config.refreshRateLimit),
    }),
  )

  app.use(notFoundHandler)
  app.use(createErrorHandler({ nodeEnv: config.nodeEnv, logger }))

  return app
}
