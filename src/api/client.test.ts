import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import {
  NETWORK_ERROR_MESSAGE,
  REFRESH_LOCK_NAME,
  REFRESH_PATH,
  UNEXPECTED_ERROR_MESSAGE,
  createApiClient,
  mapResult,
  ok,
} from './client.ts'
import type { LockRunner } from './client.ts'
import { createTokenStore } from './tokenStore.ts'

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const unauthorized = () => jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } })
const refreshed = (accessToken: string) => jsonResponse(200, { accessToken })

const noLock: LockRunner = (_name, task) => task()

function setup(initialToken?: string) {
  const fetchMock: Mock<typeof fetch> = vi.fn<typeof fetch>()
  const tokens = createTokenStore()
  if (initialToken !== undefined) tokens.set(initialToken)
  const client = createApiClient({ fetch: fetchMock, tokens, lock: noLock })
  return { client, fetchMock, tokens }
}

const headersOf = (init: RequestInit | undefined) => (init?.headers ?? {}) as Record<string, string>

const callsTo = (fetchMock: Mock<typeof fetch>, path: string) =>
  fetchMock.mock.calls.filter(([url]) => url === path)

/** A promise you settle by hand, to hold a request on the wire. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('request', () => {
  it('sends JSON with credentials, the fetch header and the bearer token, and returns the parsed body', async () => {
    const { client, fetchMock } = setup('token-1')
    fetchMock.mockResolvedValue(jsonResponse(201, { id: '1' }))

    const result = await client.request<{ id: string }>('/api/things', { method: 'POST', body: { a: 1 } })

    expect(result).toEqual({ ok: true, data: { id: '1' } })
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('/api/things')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    expect(init?.body).toBe('{"a":1}')
    expect(headersOf(init)).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Authorization: 'Bearer token-1',
    })
  })

  it('declares JSON on bodiless non-GET requests, as the CSRF guard requires, and none on GET', async () => {
    const { client, fetchMock } = setup()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {}))

    expect(await client.request<void>('/api/auth/logout', { method: 'POST', auth: 'none' })).toEqual(ok(undefined))
    await client.request('/api/x', { auth: 'none' })

    expect(headersOf(fetchMock.mock.calls[0]?.[1])).toMatchObject({ 'Content-Type': 'application/json' })
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined()
    expect(headersOf(fetchMock.mock.calls[1]?.[1])).not.toHaveProperty('Content-Type')
  })

  it("sends no token with auth: 'none' and returns its 401 as is", async () => {
    const { client, fetchMock } = setup('token-1')
    fetchMock.mockResolvedValue(
      jsonResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }),
    )

    const result = await client.request('/api/auth/login', { method: 'POST', body: {}, auth: 'none' })

    expect(result).toEqual({ ok: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(headersOf(fetchMock.mock.calls[0]?.[1])).not.toHaveProperty('Authorization')
  })

  it('returns the server error, including field messages', async () => {
    const { client, fetchMock } = setup()
    const error = { code: 'VALIDATION_ERROR', message: 'Invalid', fields: { email: ['Enter a valid email address'] } }
    fetchMock.mockResolvedValue(jsonResponse(400, { error }))

    expect(await client.request('/api/x', { method: 'POST', body: {} })).toEqual({ ok: false, error })
  })

  it('maps a fetch rejection to NETWORK_ERROR', async () => {
    const { client, fetchMock } = setup()
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    expect(await client.request('/api/x')).toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE },
    })
  })

  it.each([
    ['a non-JSON error body', () => new Response('Bad Gateway', { status: 502 })],
    ['an empty error body', () => new Response(null, { status: 500 })],
    ['an error body of the wrong shape', () => jsonResponse(500, { message: 'nope' })],
    ['a non-JSON success body', () => new Response('<html>', { status: 200 })],
  ])('maps %s to UNEXPECTED_RESPONSE', async (_label, response) => {
    const { client, fetchMock } = setup()
    fetchMock.mockResolvedValue(response())

    expect(await client.request('/api/x')).toEqual({
      ok: false,
      error: { code: 'UNEXPECTED_RESPONSE', message: UNEXPECTED_ERROR_MESSAGE },
    })
  })

  it('never shows internal error details to users', async () => {
    const { client, fetchMock } = setup()
    fetchMock.mockResolvedValue(
      jsonResponse(500, { error: { code: 'INTERNAL_ERROR', message: 'relation "users" does not exist' } }),
    )

    expect(await client.request('/api/x')).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: UNEXPECTED_ERROR_MESSAGE },
    })
  })
})

describe('401 handling', () => {
  it('refreshes once on a 401, stores the new token and retries with it', async () => {
    const { client, fetchMock, tokens } = setup('expired')
    fetchMock
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(refreshed('fresh'))
      .mockResolvedValueOnce(jsonResponse(200, { user: { id: '1' } }))

    const result = await client.request('/api/auth/me')

    expect(result).toEqual({ ok: true, data: { user: { id: '1' } } })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me', REFRESH_PATH, '/api/auth/me'])
    const refreshInit = fetchMock.mock.calls[1]?.[1]
    expect(refreshInit?.method).toBe('POST')
    expect(refreshInit?.credentials).toBe('include')
    expect(headersOf(refreshInit)).toMatchObject({ 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' })
    expect(headersOf(refreshInit)).not.toHaveProperty('Authorization')
    expect(headersOf(fetchMock.mock.calls[2]?.[1])).toMatchObject({ Authorization: 'Bearer fresh' })
    expect(tokens.get()).toBe('fresh')
  })

  it('retries only once: a second 401 is returned to the caller', async () => {
    const { client, fetchMock } = setup('expired')
    fetchMock
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(refreshed('fresh'))
      .mockResolvedValueOnce(unauthorized())

    const result = await client.request('/api/auth/me')

    expect(result.ok).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('shares one refresh between concurrent 401s and retries each request', async () => {
    const { client, fetchMock } = setup('expired')
    const refresh = deferred<Response>()
    fetchMock.mockImplementation((input, init) => {
      if (input === REFRESH_PATH) return refresh.promise
      const auth = headersOf(init).Authorization
      return Promise.resolve(auth === 'Bearer fresh' ? jsonResponse(200, { path: input }) : unauthorized())
    })

    const pending = Promise.all([client.request('/api/a'), client.request('/api/b'), client.request('/api/c')])
    await vi.waitFor(() => expect(callsTo(fetchMock, REFRESH_PATH)).toHaveLength(1))
    refresh.resolve(refreshed('fresh'))

    expect(await pending).toEqual([ok({ path: '/api/a' }), ok({ path: '/api/b' }), ok({ path: '/api/c' })])
    expect(callsTo(fetchMock, REFRESH_PATH)).toHaveLength(1)
  })

  it('does not refresh again when the token was already renewed while the request was in flight', async () => {
    const { client, fetchMock, tokens } = setup('old')
    fetchMock.mockImplementation((_input, init) =>
      Promise.resolve(headersOf(init).Authorization === 'Bearer new' ? jsonResponse(200, {}) : unauthorized()),
    )
    const stale = deferred<Response>()
    fetchMock.mockReturnValueOnce(stale.promise)

    const pending = client.request('/api/x')
    tokens.set('new') // e.g. another request's refresh completed meanwhile
    stale.resolve(unauthorized())

    expect(await pending).toEqual(ok({}))
    expect(callsTo(fetchMock, REFRESH_PATH)).toHaveLength(0)
  })

  it('clears the token and notifies listeners when the refresh is rejected', async () => {
    const { client, fetchMock, tokens } = setup('expired')
    const onExpired = vi.fn()
    client.onSessionExpired(onExpired)
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized())

    const result = await client.request('/api/auth/me')

    expect(result).toEqual({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(tokens.get()).toBeUndefined()
    expect(onExpired).toHaveBeenCalledOnce()
  })

  it('keeps the session when the refresh fails on the network', async () => {
    const { client, fetchMock, tokens } = setup('expired')
    const onExpired = vi.fn()
    client.onSessionExpired(onExpired)
    fetchMock.mockResolvedValueOnce(unauthorized()).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    const result = await client.request('/api/auth/me')

    expect(result.ok).toBe(false)
    expect(tokens.get()).toBe('expired')
    expect(onExpired).not.toHaveBeenCalled()
  })

  it('does not wipe a token stored by a login that finished during a failing refresh', async () => {
    const { client, fetchMock, tokens } = setup()
    const onExpired = vi.fn()
    client.onSessionExpired(onExpired)
    const refresh = deferred<Response>()
    fetchMock.mockReturnValueOnce(refresh.promise)

    const pending = client.refresh()
    tokens.set('from-login')
    refresh.resolve(unauthorized())
    await pending

    expect(tokens.get()).toBe('from-login')
    expect(onExpired).not.toHaveBeenCalled()
  })

  it('stops notifying a listener after it unsubscribes', async () => {
    const { client, fetchMock } = setup()
    const onExpired = vi.fn()
    client.onSessionExpired(onExpired)()
    fetchMock.mockResolvedValue(unauthorized())

    await client.refresh()

    expect(onExpired).not.toHaveBeenCalled()
  })

  it('runs the refresh under the cross-tab lock', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(refreshed('fresh'))
    const lockNames: string[] = []
    const lock: LockRunner = (name, task) => {
      lockNames.push(name)
      return task()
    }
    const client = createApiClient({ fetch: fetchMock, lock })

    expect(await client.refresh()).toEqual(ok(undefined))
    expect(lockNames).toEqual([REFRESH_LOCK_NAME])
    expect(client.tokens.get()).toBe('fresh')
  })

  it('starts a new refresh once the previous one has settled', async () => {
    const { client, fetchMock } = setup()
    fetchMock.mockResolvedValueOnce(refreshed('one')).mockResolvedValueOnce(refreshed('two'))

    await client.refresh()
    await client.refresh()

    expect(callsTo(fetchMock, REFRESH_PATH)).toHaveLength(2)
    expect(client.tokens.get()).toBe('two')
  })
})

describe('mapResult', () => {
  it('maps data and passes errors through', () => {
    expect(mapResult(ok(2), (n) => n * 2)).toEqual({ ok: true, data: 4 })
    const failure = { ok: false, error: { code: 'X', message: 'x' } } as const
    expect(mapResult(failure, () => 1)).toBe(failure)
  })
})
