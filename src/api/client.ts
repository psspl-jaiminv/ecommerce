/**
 * Typed wrapper around `fetch` for the same-origin JSON API under `/api`.
 *
 * - It never throws: every outcome, including network failures and unexpected
 *   responses, is returned as a {@link Result}, so callers must handle errors.
 * - It owns the in-memory access token ({@link TokenStore}), sends it as
 *   `Authorization: Bearer`, and on a `401` renews it once through
 *   `POST /api/auth/refresh` (one refresh at a time, shared by all callers)
 *   before retrying the request.
 */
import { createTokenStore } from './tokenStore.ts'
import type { TokenStore } from './tokenStore.ts'

/** Error codes the API (or this client) can produce. Unknown server codes still type-check. */
export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'EMAIL_TAKEN'
  | 'INVALID_CREDENTIALS'
  | 'UNAUTHENTICATED'
  | 'RATE_LIMITED'
  | 'CSRF_REJECTED'
  | 'INTERNAL_ERROR'
  /** The request never reached the server (offline, DNS, connection refused, ...). */
  | 'NETWORK_ERROR'
  /** The server answered with something that is not the documented JSON shape. */
  | 'UNEXPECTED_RESPONSE'
  | (string & {})

/** Per-field validation messages, keyed by request body property. */
export type ApiFieldErrors = Readonly<Partial<Record<string, readonly string[]>>>

export interface ApiError {
  readonly code: ApiErrorCode
  /** Safe to show to users. */
  readonly message: string
  readonly fields?: ApiFieldErrors
}

export type Result<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiError }

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * - `bearer` (default): send the access token and, on a `401`, refresh it once
 *   and retry.
 * - `none`: send no token and treat a `401` as the answer. For the auth
 *   endpoints themselves, where a `401` means "wrong password" or "refresh
 *   cookie rejected" and refreshing would be wrong or recursive.
 */
export type AuthMode = 'bearer' | 'none'

export interface RequestOptions {
  readonly method?: HttpMethod
  /** Serialised as JSON. */
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly auth?: AuthMode
}

/** Runs `task` while holding the named lock; see {@link webLock}. */
export type LockRunner = <T>(name: string, task: () => Promise<T>) => Promise<T>

export interface ApiClient {
  readonly request: <T>(path: string, options?: RequestOptions) => Promise<Result<T>>
  /**
   * Exchanges the refresh cookie for a new access token. Concurrent calls share
   * one request. If the server rejects the cookie, the token is cleared and
   * session-expired listeners are notified; a network failure leaves both alone,
   * because the session may still be valid.
   */
  readonly refresh: () => Promise<Result<void>>
  readonly tokens: TokenStore
  /** Called when a refresh is rejected, i.e. the user is no longer signed in. Returns an unsubscribe function. */
  readonly onSessionExpired: (listener: () => void) => () => void
}

export interface ApiClientDeps {
  /** Defaults to the global `fetch`, looked up per call so tests can stub it. */
  readonly fetch?: typeof fetch
  readonly tokens?: TokenStore
  readonly lock?: LockRunner
}

export const REFRESH_PATH = '/api/auth/refresh'
/** Lock name shared by every tab of this origin, so only one tab rotates the refresh cookie at a time. */
export const REFRESH_LOCK_NAME = 'ecommerce-auth-refresh'

export const NETWORK_ERROR_MESSAGE =
  'Could not reach the server. Check your connection and try again.'
export const UNEXPECTED_ERROR_MESSAGE = 'Something went wrong. Please try again.'

const networkError: ApiError = { code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE }
const unexpectedError: ApiError = { code: 'UNEXPECTED_RESPONSE', message: UNEXPECTED_ERROR_MESSAGE }

export const ok = <T>(data: T): Result<T> => ({ ok: true, data })
export const fail = <T = never>(error: ApiError): Result<T> => ({ ok: false, error })

/** Transforms the data of a successful result; errors pass through unchanged. */
export function mapResult<T, U>(result: Result<T>, fn: (data: T) => U): Result<U> {
  return result.ok ? ok(fn(result.data)) : result
}

/**
 * Serialises `task` across all tabs of this origin with the Web Locks API.
 * The server treats two parallel refreshes with the same cookie as token theft
 * and revokes the session, so tabs must take turns. Where the API is missing,
 * this falls back to the in-tab deduplication alone.
 */
export const webLock: LockRunner = (name, task) => {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  return locks ? locks.request(name, task) : task()
}

/** A response, or `undefined` status when the request never reached the server. */
interface Sent<T> {
  readonly status: number | undefined
  readonly result: Result<T>
}

interface AccessTokenBody {
  readonly accessToken: string
}

export function createApiClient({
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  tokens = createTokenStore(),
  lock = webLock,
}: ApiClientDeps = {}): ApiClient {
  const expiredListeners = new Set<() => void>()
  let refreshInFlight: Promise<Result<void>> | undefined

  async function send<T>(path: string, options: RequestOptions, token: string | undefined): Promise<Sent<T>> {
    const { method = 'GET', body, signal } = options
    const headers: Record<string, string> = {
      Accept: 'application/json',
      // Required by /refresh and /logout as a CSRF check; harmless elsewhere
      // because every call is same-origin.
      'X-Requested-With': 'fetch',
    }
    // The server's CSRF guard rejects any non-GET request that is not declared
    // as JSON, including bodiless ones such as logout.
    if (method !== 'GET') headers['Content-Type'] = 'application/json'
    if (token !== undefined) headers.Authorization = `Bearer ${token}`

    let response: Response
    try {
      response = await fetchImpl(path, {
        method,
        headers,
        // The refresh cookie must travel with auth calls.
        credentials: 'include',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch {
      return { status: undefined, result: fail(networkError) }
    }
    return { status: response.status, result: await toResult<T>(response) }
  }

  async function performRefresh(): Promise<Result<void>> {
    const tokenBefore = tokens.get()
    const { status, result } = await send<AccessTokenBody>(REFRESH_PATH, { method: 'POST' }, undefined)
    if (result.ok) {
      if (typeof result.data.accessToken !== 'string') return fail(unexpectedError)
      tokens.set(result.data.accessToken)
      return ok(undefined)
    }
    // Only a server verdict ends the session, and only if nobody signed in
    // (and stored a fresh token) while this refresh was on the wire.
    if (status !== undefined && tokens.get() === tokenBefore) {
      tokens.clear()
      for (const listener of expiredListeners) listener()
    }
    return result
  }

  function refresh(): Promise<Result<void>> {
    refreshInFlight ??= lock(REFRESH_LOCK_NAME, performRefresh).finally(() => {
      refreshInFlight = undefined
    })
    return refreshInFlight
  }

  async function request<T>(path: string, options: RequestOptions = {}): Promise<Result<T>> {
    if (options.auth === 'none') return (await send<T>(path, options, undefined)).result

    const sentToken = tokens.get()
    const first = await send<T>(path, options, sentToken)
    if (first.status !== 401) return first.result

    // If another caller already renewed the token while this request was on
    // the wire, retry with that one instead of rotating the cookie again.
    const current = tokens.get()
    const renewed = current !== undefined && current !== sentToken ? ok(undefined) : await refresh()
    if (!renewed.ok) return first.result
    return (await send<T>(path, options, tokens.get())).result
  }

  function onSessionExpired(listener: () => void): () => void {
    expiredListeners.add(listener)
    return () => {
      expiredListeners.delete(listener)
    }
  }

  return { request, refresh, tokens, onSessionExpired }
}

/** The app-wide client. Its token store is the single in-memory home of the access token. */
export const apiClient: ApiClient = createApiClient()

/**
 * Parses a response into a result (`undefined` data for 204 No Content). The
 * success body is trusted to match `T`: it comes from our own API, whose
 * contract is mirrored by the types in `src/api/`.
 */
async function toResult<T>(response: Response): Promise<Result<T>> {
  const payload = await readJson(response)
  if (response.ok) {
    if (response.status === 204) return ok(undefined as T)
    return payload.ok ? ok(payload.value as T) : fail(unexpectedError)
  }
  return fail(payload.ok ? toApiError(payload.value) : unexpectedError)
}

type JsonPayload = { readonly ok: true; readonly value: unknown } | { readonly ok: false }

async function readJson(response: Response): Promise<JsonPayload> {
  try {
    const text = await response.text()
    return text === '' ? { ok: false } : { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Narrows an `{ error: { code, message, fields? } }` body; anything else is unexpected. */
function toApiError(body: unknown): ApiError {
  if (!isRecord(body) || !isRecord(body.error)) return unexpectedError
  const { code, message, fields } = body.error
  if (typeof code !== 'string' || typeof message !== 'string') return unexpectedError
  // Server-side failures may carry internal detail in development; never show it.
  if (code === 'INTERNAL_ERROR') return { code, message: UNEXPECTED_ERROR_MESSAGE }
  const parsedFields = toFieldErrors(fields)
  return parsedFields ? { code, message, fields: parsedFields } : { code, message }
}

function toFieldErrors(fields: unknown): ApiFieldErrors | undefined {
  if (!isRecord(fields)) return undefined
  const entries = Object.entries(fields).filter(
    (entry): entry is [string, string[]] =>
      Array.isArray(entry[1]) && entry[1].every((message) => typeof message === 'string'),
  )
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}
