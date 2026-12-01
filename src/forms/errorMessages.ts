import type { ApiErrorCode } from '../api/client.ts'

/** User-facing copy keyed by API error code; codes not listed keep the server's message. */
export type ErrorMessages = Readonly<Partial<Record<ApiErrorCode, string>>>

/** Copy for the login and signup forms. Owned by the UI so wording does not depend on the server. */
export const AUTH_ERROR_MESSAGES = {
  INVALID_CREDENTIALS: 'Invalid email or password',
  EMAIL_TAKEN: 'An account with this email already exists',
  RATE_LIMITED: 'Too many attempts, try again later',
} as const satisfies ErrorMessages
