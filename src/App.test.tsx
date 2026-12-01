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

  /** A minimal stand-in for the API: the refresh cookie is modelled as a flag. */
  function fakeServer({ signedIn }: { signedIn: boolean }) {
    let cookieValid = signedIn
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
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
})
