import type { Request, RequestHandler } from 'express'
import type { AccessTokens } from '../../auth/tokens.js'
import { HttpError } from '../errors.js'

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/

/** 401 `UNAUTHENTICATED`; the same response for a missing, malformed, expired or tampered token. */
export const unauthenticated = (): HttpError =>
  new HttpError(401, 'UNAUTHENTICATED', 'Authentication required')

function bearerToken(req: Request): string | undefined {
  return BEARER.exec(req.headers.authorization ?? '')?.[1]
}

/** Verifies the `Authorization: Bearer <access token>` header and sets `req.userId`. */
export function createRequireAuth({
  accessTokens,
}: {
  readonly accessTokens: Pick<AccessTokens, 'verify'>
}): RequestHandler {
  return async (req, res, next) => {
    const token = bearerToken(req)
    const verified = token === undefined ? undefined : await accessTokens.verify(token)
    if (!verified?.ok) {
      res.set('WWW-Authenticate', 'Bearer')
      throw unauthenticated()
    }
    req.userId = verified.userId
    next()
  }
}

/** The user id set by `requireAuth`; throws if the route is not protected by it. */
export function authenticatedUserId(req: Request): string {
  if (req.userId === undefined) throw unauthenticated()
  return req.userId
}
