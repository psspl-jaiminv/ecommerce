import { Router } from 'express'
import type { RequestHandler } from 'express'
import { HttpError } from '../http/errors.js'
import { authenticatedUserId, unauthenticated } from '../http/middleware/requireAuth.js'
import { parseBody } from '../http/validate.js'
import type { RefreshCookie } from './refreshCookie.js'
import { loginSchema, signupSchema } from './schemas.js'
import type { AuthService, AuthSession } from './service.js'
import type { PublicUser } from './user.js'

/** Wire shape of `POST /signup` and `POST /login`. */
export interface SessionBody {
  readonly user: PublicUser
  readonly accessToken: string
}

/** Wire shape of `POST /refresh`. */
export interface AccessTokenBody {
  readonly accessToken: string
}

/** Wire shape of `GET /me`. */
export interface UserBody {
  readonly user: PublicUser
}

export interface AuthRouterDeps {
  readonly auth: AuthService
  readonly refreshCookie: RefreshCookie
  readonly requireAuth: RequestHandler
  readonly signupRateLimiter: RequestHandler
  readonly loginRateLimiter: RequestHandler
  readonly refreshRateLimiter: RequestHandler
}

export const FETCH_HEADER = 'X-Requested-With'
export const FETCH_HEADER_VALUE = 'fetch'

/**
 * Defence in depth for the cookie-authenticated endpoints: cross-site forms
 * cannot set custom headers, and cross-origin `fetch` needs a CORS preflight.
 */
const requireFetchHeader: RequestHandler = (req, _res, next) => {
  if (req.get(FETCH_HEADER) !== FETCH_HEADER_VALUE) {
    throw new HttpError(
      403,
      'CSRF_REJECTED',
      `The ${FETCH_HEADER}: ${FETCH_HEADER_VALUE} header is required`,
    )
  }
  next()
}

const emailTaken = () =>
  new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists')

/** Deliberately identical for an unknown email and a wrong password. */
const invalidCredentials = () =>
  new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password')

const invalidRefreshToken = () =>
  new HttpError(401, 'UNAUTHENTICATED', 'Your session has expired, please log in again')

const toSessionBody = ({ user, accessToken }: AuthSession): SessionBody => ({ user, accessToken })

/** Mount under `/api/auth`. Expects `cookie-parser`, `express.json()` and the CSRF guard upstream. */
export function createAuthRouter({
  auth,
  refreshCookie,
  requireAuth,
  signupRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
}: AuthRouterDeps): Router {
  const router = Router()

  // Responses carry tokens or user data; never let them be cached.
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  router.post('/signup', signupRateLimiter, async (req, res) => {
    const result = await auth.signup(parseBody(signupSchema, req.body))
    if (!result.ok) throw emailTaken()
    refreshCookie.set(res, result.refreshToken.token)
    res.status(201).json(toSessionBody(result))
  })

  router.post('/login', loginRateLimiter, async (req, res) => {
    const result = await auth.login(parseBody(loginSchema, req.body))
    if (!result.ok) throw invalidCredentials()
    refreshCookie.set(res, result.refreshToken.token)
    res.status(200).json(toSessionBody(result))
  })

  router.post('/refresh', refreshRateLimiter, requireFetchHeader, async (req, res) => {
    const token = refreshCookie.read(req)
    const result = token === undefined ? undefined : await auth.refresh(token)
    if (!result?.ok) {
      refreshCookie.clear(res)
      throw invalidRefreshToken()
    }
    refreshCookie.set(res, result.refreshToken.token)
    const body: AccessTokenBody = { accessToken: result.accessToken }
    res.status(200).json(body)
  })

  router.post('/logout', requireFetchHeader, async (req, res) => {
    const token = refreshCookie.read(req)
    if (token !== undefined) await auth.logout(token)
    refreshCookie.clear(res)
    res.status(204).end()
  })

  router.get('/me', requireAuth, async (req, res) => {
    const user = await auth.getUser(authenticatedUserId(req))
    // A valid token for a deleted account.
    if (!user) throw unauthenticated()
    const body: UserBody = { user }
    res.status(200).json(body)
  })

  return router
}
