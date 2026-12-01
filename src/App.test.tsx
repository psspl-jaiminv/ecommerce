import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { createAuthApi } from './api/auth.ts'
import { createApiClient } from './api/client.ts'
import { AuthProvider } from './auth/AuthContext.tsx'
import { renderApp, testUser } from './test/renderApp.tsx'

describe('auth journey', () => {
  it('signs up, lands on home, logs out and logs back in', async () => {
    const { user, api } = renderApp('/signup')

    await screen.findByRole('heading', { name: 'Create an account' })
    await user.type(screen.getByLabelText('Email'), testUser.email)
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: 'Sign up' }))

    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(`Signed in as ${testUser.email}`)

    await user.click(screen.getByRole('button', { name: 'Log out' }))
    await screen.findByRole('heading', { name: 'Log in' })
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument()
    // Logout replaced the history entry, so going back cannot re-show home.

    await user.type(screen.getByLabelText('Email'), testUser.email)
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByText(/Signed in as/)).toBeInTheDocument()
    expect(api.signup).toHaveBeenCalledOnce()
    expect(api.logout).toHaveBeenCalledOnce()
    expect(api.login).toHaveBeenCalledExactlyOnceWith({ email: testUser.email, password: 'password1' })
  })

  it('moves between the login and signup pages through their links', async () => {
    const { user } = renderApp('/login')

    await user.click(await screen.findByRole('link', { name: 'Sign up' }))
    expect(await screen.findByRole('heading', { name: 'Create an account' })).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Log in' }))
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})

describe('auth over HTTP (real client, fetch mocked)', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  const PASSWORD = 'password1'

  /**
   * A minimal stand-in for the API: the refresh cookie is modelled as a flag and
   * `existingEmails` holds the registered accounts (all with PASSWORD).
   */
  function fakeServer({ signedIn, existingEmails = [] }: { signedIn: boolean; existingEmails?: string[] }) {
    let cookieValid = signedIn
    const accounts = new Set(existingEmails)
    const session = (status: number, email: string) => {
      cookieValid = true
      return json(status, { user: { ...testUser, email }, accessToken: 'jwt' })
    }
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { email: string; password: string }) : null
      switch (input) {
        case '/api/auth/signup':
          if (body === null) break
          if (accounts.has(body.email)) {
            return Promise.resolve(
              json(409, { error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' } }),
            )
          }
          accounts.add(body.email)
          return Promise.resolve(session(201, body.email))
        case '/api/auth/login':
          if (body === null) break
          return Promise.resolve(
            accounts.has(body.email) && body.password === PASSWORD
              ? session(200, body.email)
              : json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }),
          )
      }
      switch (input) {
        case '/api/auth/refresh':
          return Promise.resolve(
            cookieValid
              ? json(200, { accessToken: 'jwt' })
              : json(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }),
          )
        case '/api/auth/me':
          return Promise.resolve(
            auth === 'Bearer jwt'
              ? json(200, { user: testUser })
              : json(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } }),
          )
        case '/api/auth/logout':
          cookieValid = false
          return Promise.resolve(new Response(null, { status: 204 }))
        default:
          return Promise.resolve(json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }))
      }
    })
    return fetchMock
  }

  function renderWithClient(route: string, fetchMock: typeof fetch) {
    const api = createAuthApi(createApiClient({ fetch: fetchMock, lock: (_name, task) => task() }))
    const user = userEvent.setup()
    const { unmount } = render(
      <MemoryRouter initialEntries={[route]}>
        <AuthProvider api={api}>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    )
    return { user, unmount }
  }

  it('keeps the user signed in across a reload through a silent refresh, with nothing in web storage', async () => {
    const fetchMock = fakeServer({ signedIn: true })
    renderWithClient('/', fetchMock)

    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(testUser.email)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/refresh', '/api/auth/me'])
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('logs out to /login, and / then redirects to /login', async () => {
    const fetchMock = fakeServer({ signedIn: true })
    const { user, unmount } = renderWithClient('/', fetchMock)

    await user.click(await screen.findByRole('button', { name: 'Log out' }))
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()

    // A fresh load of / after logout: the cookie is gone server-side.
    unmount()
    renderWithClient('/', fetchMock)
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })

  const urls = (fetchMock: ReturnType<typeof fakeServer>) => fetchMock.mock.calls.map(([url]) => url)

  it('signs a new user up at /signup, lands on / with their email and keeps the token out of web storage', async () => {
    const fetchMock = fakeServer({ signedIn: false })
    const { user } = renderWithClient('/signup', fetchMock)

    await user.type(await screen.findByLabelText('Email'), 'new@example.com')
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Sign up' }))

    expect(await screen.findByText(/Signed in as/)).toHaveTextContent('Signed in as new@example.com')
    expect(urls(fetchMock)).toEqual(['/api/auth/refresh', '/api/auth/signup'])
    const [, init] = fetchMock.mock.calls[1] ?? []
    expect(init?.credentials).toBe('include')
    expect(init?.headers).toMatchObject({ 'X-Requested-With': 'fetch' })
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('shows "Invalid email or password" for wrong credentials and does not try to refresh', async () => {
    const fetchMock = fakeServer({ signedIn: false, existingEmails: [testUser.email] })
    const { user } = renderWithClient('/login', fetchMock)

    await user.type(await screen.findByLabelText('Email'), testUser.email)
    await user.type(screen.getByLabelText('Password'), 'wrong-password')
    await user.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument()
    // Only the mount-time silent refresh: the login 401 must not trigger another.
    expect(urls(fetchMock)).toEqual(['/api/auth/refresh', '/api/auth/login'])
  })

  it('shows the already-exists message for a duplicate signup', async () => {
    const fetchMock = fakeServer({ signedIn: false, existingEmails: [testUser.email] })
    const { user } = renderWithClient('/signup', fetchMock)

    await user.type(await screen.findByLabelText('Email'), testUser.email)
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Sign up' }))

    expect(await screen.findByText('An account with this email already exists')).toBeInTheDocument()
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument()
  })

  it('shows field errors for invalid input without sending any auth request', async () => {
    const fetchMock = fakeServer({ signedIn: false })
    const { user } = renderWithClient('/signup', fetchMock)

    await user.type(await screen.findByLabelText('Email'), 'not-an-email')
    await user.type(screen.getByLabelText('Password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Sign up' }))

    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true')
    expect(urls(fetchMock)).toEqual(['/api/auth/refresh'])
  })

  it('redirects a signed-in user (restored by the silent refresh) from /login and /signup to /', async () => {
    for (const route of ['/login', '/signup']) {
      const { unmount } = renderWithClient(route, fakeServer({ signedIn: true }))
      expect(await screen.findByText(/Signed in as/)).toBeInTheDocument()
      unmount()
    }
  })
})
