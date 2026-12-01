/**
 * Client for the auth endpoints under `/api/auth` (see the README's
 * "API endpoints" and "Authentication" sections). Types mirror the server
 * contract as sent over the wire, so dates are ISO strings.
 */
import { apiClient, mapResult } from './client.ts'
import type { ApiClient, Result } from './client.ts'

export interface PublicUser {
  readonly id: string
  readonly email: string
  /** ISO 8601 timestamp. */
  readonly createdAt: string
}

export interface SignupInput {
  readonly email: string
  readonly password: string
}

export interface LoginInput {
  readonly email: string
  readonly password: string
}

/** The auth API as a dependency, so it can be replaced in tests. */
export interface AuthApi {
  /** 201 on success; fails with `VALIDATION_ERROR`, `EMAIL_TAKEN` or `RATE_LIMITED`. */
  readonly signup: (input: SignupInput) => Promise<Result<PublicUser>>
  /** Fails with `VALIDATION_ERROR`, `INVALID_CREDENTIALS` or `RATE_LIMITED`. */
  readonly login: (input: LoginInput) => Promise<Result<PublicUser>>
  /** Revokes the refresh cookie and forgets the access token. Idempotent on the server. */
  readonly logout: () => Promise<Result<void>>
  /** Silent refresh: trades the refresh cookie for a new access token. */
  readonly refresh: () => Promise<Result<void>>
  /** The signed-in user, or `UNAUTHENTICATED`. Refreshes and retries once on a 401. */
  readonly me: () => Promise<Result<PublicUser>>
  /** Notified when the session ends behind the app's back (refresh rejected). */
  readonly onSessionExpired: (listener: () => void) => () => void
}

interface SessionBody {
  readonly user: PublicUser
  readonly accessToken: string
}

interface UserBody {
  readonly user: PublicUser
}

export function createAuthApi(client: ApiClient): AuthApi {
  const startSession = (result: Result<SessionBody>): Result<PublicUser> =>
    mapResult(result, ({ user, accessToken }) => {
      client.tokens.set(accessToken)
      return user
    })

  return {
    signup: async (input) =>
      startSession(await client.request<SessionBody>('/api/auth/signup', { method: 'POST', body: input, auth: 'none' })),

    login: async (input) =>
      startSession(await client.request<SessionBody>('/api/auth/login', { method: 'POST', body: input, auth: 'none' })),

    logout: async () => {
      const result = await client.request<void>('/api/auth/logout', { method: 'POST', auth: 'none' })
      // On failure the refresh cookie is still valid, so keep the session whole.
      if (result.ok) client.tokens.clear()
      return result
    },

    refresh: () => client.refresh(),

    me: async () => mapResult(await client.request<UserBody>('/api/auth/me'), ({ user }) => user),

    onSessionExpired: (listener) => client.onSessionExpired(listener),
  }
}

export const authApi: AuthApi = createAuthApi(apiClient)
