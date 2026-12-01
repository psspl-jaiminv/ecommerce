import { createHash, randomBytes } from 'node:crypto'
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose'
import type { Clock } from '../clock.js'
import type { JwtConfig } from '../config.js'

const ALGORITHM = 'HS256'

export type AccessTokenVerification =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: 'expired' | 'invalid' }

export interface AccessTokens {
  /** HS256 JWT with claims `sub`, `iat`, `exp`, `iss` and `aud`. */
  sign(userId: string): Promise<string>
  /** Never throws: malformed, tampered, foreign or expired tokens resolve to a failure. */
  verify(token: string): Promise<AccessTokenVerification>
}

export interface AccessTokensDeps {
  readonly jwt: Pick<JwtConfig, 'secret' | 'issuer' | 'audience' | 'accessTokenTtlSec'>
  readonly clock: Clock
}

const toEpochSeconds = (date: Date): number => Math.floor(date.getTime() / 1000)

export function createAccessTokens({ jwt, clock }: AccessTokensDeps): AccessTokens {
  const key = new TextEncoder().encode(jwt.secret)

  return {
    sign(userId) {
      const iat = toEpochSeconds(clock())
      return new SignJWT()
        .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
        .setSubject(userId)
        .setIssuedAt(iat)
        .setExpirationTime(iat + jwt.accessTokenTtlSec)
        .setIssuer(jwt.issuer)
        .setAudience(jwt.audience)
        .sign(key)
    },

    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: [ALGORITHM],
          issuer: jwt.issuer,
          audience: jwt.audience,
          requiredClaims: ['sub', 'iat', 'exp'],
          currentDate: clock(),
        })
        // `requiredClaims` guarantees presence, not type.
        if (typeof payload.sub !== 'string' || payload.sub === '') {
          return { ok: false, reason: 'invalid' }
        }
        return { ok: true, userId: payload.sub }
      } catch (err) {
        if (err instanceof joseErrors.JWTExpired) return { ok: false, reason: 'expired' }
        if (err instanceof joseErrors.JOSEError) return { ok: false, reason: 'invalid' }
        throw err
      }
    },
  }
}

/** 256 random bits, base64url. The raw value only ever lives in the client's cookie. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

/** SHA-256 of a refresh token: the only form that is persisted. */
export function hashRefreshToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}
