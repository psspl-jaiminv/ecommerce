import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { createAuthApi } from './auth.ts'
import type { PublicUser } from './auth.ts'
import { createApiClient } from './client.ts'
import { createTokenStore } from './tokenStore.ts'

const user: PublicUser = {
  id: '6f1c2a4e-8d7b-4c1a-9e2f-3b5d7a9c1e0f',
  email: 'ada@example.com',
  createdAt: '2026-11-27T12:00:00.000Z',
}

const credentials = { email: 'ada@example.com', password: 'password1' }

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function setup(initialToken?: string) {
  const fetchMock: Mock<typeof fetch> = vi.fn<typeof fetch>()
  const tokens = createTokenStore()
  if (initialToken !== undefined) tokens.set(initialToken)
  const api = createAuthApi(createApiClient({ fetch: fetchMock, tokens, lock: (_name, task) => task() }))
  return { api, fetchMock, tokens }
}

function sentRequest(fetchMock: Mock<typeof fetch>, index = 0) {
  const [url, init] = fetchMock.mock.calls[index] ?? []
  if (typeof url !== 'string' || !init) throw new Error('fetch was not called with a URL and options')
  return { url, init, headers: (init.headers ?? {}) as Record<string, string> }
}

describe('auth API', () => {
  it.each(['signup', 'login'] as const)(
    '%s POSTs the credentials, stores the access token in memory and returns the user',
    async (call) => {
      const { api, fetchMock, tokens } = setup()
      fetchMock.mockResolvedValue(jsonResponse(call === 'signup' ? 201 : 200, { user, accessToken: 'jwt-1' }))

      expect(await api[call](credentials)).toEqual({ ok: true, data: user })

      const { url, init, headers } = sentRequest(fetchMock)
      expect(url).toBe(`/api/auth/${call}`)
      expect(init.method).toBe('POST')
      expect(init.body).toBe(JSON.stringify(credentials))
      expect(init.credentials).toBe('include')
      expect(headers).not.toHaveProperty('Authorization')
      expect(tokens.get()).toBe('jwt-1')
    },
  )

  it('never writes the token to web storage', async () => {
    const { api, fetchMock } = setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    fetchMock.mockResolvedValue(jsonResponse(200, { user, accessToken: 'jwt-1' }))

    await api.login(credentials)

    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
    setItem.mockRestore()
  })

  it('does not refresh on a login 401 (wrong credentials) and keeps no token', async () => {
    const { api, fetchMock, tokens } = setup()
    const error = { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' }
    fetchMock.mockResolvedValue(jsonResponse(401, { error }))

    expect(await api.login(credentials)).toEqual({ ok: false, error })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(tokens.get()).toBeUndefined()
  })

  it('returns the 409 email-taken error from signup', async () => {
    const { api, fetchMock } = setup()
    const error = { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' }
    fetchMock.mockResolvedValue(jsonResponse(409, { error }))

    expect(await api.signup(credentials)).toEqual({ ok: false, error })
  })

  it('me sends the bearer token and unwraps the user', async () => {
    const { api, fetchMock } = setup('jwt-1')
    fetchMock.mockResolvedValue(jsonResponse(200, { user }))

    expect(await api.me()).toEqual({ ok: true, data: user })
    const { url, init, headers } = sentRequest(fetchMock)
    expect(url).toBe('/api/auth/me')
    expect(init.method).toBe('GET')
    expect(headers.Authorization).toBe('Bearer jwt-1')
  })

  it('refresh trades the cookie for a token with the fetch header', async () => {
    const { api, fetchMock, tokens } = setup()
    fetchMock.mockResolvedValue(jsonResponse(200, { accessToken: 'jwt-2' }))

    expect(await api.refresh()).toEqual({ ok: true, data: undefined })
    const { url, init, headers } = sentRequest(fetchMock)
    expect(url).toBe('/api/auth/refresh')
    expect(init.method).toBe('POST')
    expect(headers['X-Requested-With']).toBe('fetch')
    expect(tokens.get()).toBe('jwt-2')
  })

  it('logout POSTs with the fetch header and forgets the token on success', async () => {
    const { api, fetchMock, tokens } = setup('jwt-1')
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

    expect(await api.logout()).toEqual({ ok: true, data: undefined })
    const { url, init, headers } = sentRequest(fetchMock)
    expect(url).toBe('/api/auth/logout')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(headers).toMatchObject({ 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' })
    expect(tokens.get()).toBeUndefined()
  })

  it('logout keeps the token when the request fails, because the session is still valid', async () => {
    const { api, fetchMock, tokens } = setup('jwt-1')
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    expect((await api.logout()).ok).toBe(false)
    expect(tokens.get()).toBe('jwt-1')
  })
})
