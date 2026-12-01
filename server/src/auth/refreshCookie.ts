import type { CookieOptions, Request, Response } from 'express'
import type { Config } from '../config.js'

export const REFRESH_COOKIE_NAME = 'rt'
/** The cookie is only sent to the auth endpoints, never to the rest of the API. */
export const REFRESH_COOKIE_PATH = '/api/auth'

export interface RefreshCookie {
  /** The raw refresh token from the request, if any. Requires `cookie-parser`. */
  read(req: Request): string | undefined
  set(res: Response, token: string): void
  clear(res: Response): void
}

export function createRefreshCookie(
  config: Pick<Config, 'nodeEnv'> & { readonly jwt: Pick<Config['jwt'], 'refreshTokenTtlSec'> },
): RefreshCookie {
  const attributes: CookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.nodeEnv === 'production',
    path: REFRESH_COOKIE_PATH,
  }
  const maxAge = config.jwt.refreshTokenTtlSec * 1000

  return {
    read(req) {
      const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[
        REFRESH_COOKIE_NAME
      ]
      return typeof value === 'string' && value !== '' ? value : undefined
    },
    set(res, token) {
      res.cookie(REFRESH_COOKIE_NAME, token, { ...attributes, maxAge })
    },
    clear(res) {
      // Attributes must match the ones the cookie was set with, or browsers keep it.
      res.clearCookie(REFRESH_COOKIE_NAME, attributes)
    },
  }
}
