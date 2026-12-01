import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { describe, expect, it } from 'vitest'
import { fail, ok, NETWORK_ERROR_MESSAGE } from '../api/client.ts'
import type { Result } from '../api/client.ts'
import {
  createFakeAuthApi,
  createSignedInAuthApi,
  deferred,
  renderApp,
  testUser,
} from '../test/renderApp.tsx'
import { LoginPage } from '../pages/LoginPage.tsx'
import { AuthProvider } from './AuthContext.tsx'
import { GuestRoute } from './GuestRoute.tsx'
import { ProtectedRoute } from './ProtectedRoute.tsx'

function LocationProbe() {
  const { pathname, search, hash } = useLocation()
  return <p data-testid="location">{`${pathname}${search}${hash}`}</p>
}

describe('AuthProvider session restore', () => {
  it('shows a spinner while the silent refresh is in flight', async () => {
    const api = createFakeAuthApi()
    const refresh = deferred<Result<void>>()
    api.refresh.mockReturnValue(refresh.promise)
    renderApp('/', api)

    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
    refresh.resolve(ok(undefined))
    expect(await screen.findByText(/Signed in as/)).toBeInTheDocument()
  })

  it('restores the session on mount: refresh, then /me', async () => {
    const api = createSignedInAuthApi()
    renderApp('/', api)

    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(testUser.email)
    expect(api.refresh).toHaveBeenCalled()
    expect(api.me).toHaveBeenCalled()
    expect(api.refresh.mock.invocationCallOrder[0]).toBeLessThan(api.me.mock.invocationCallOrder[0] ?? 0)
  })

  it('does not ask /me when there is no session to refresh', async () => {
    const api = createFakeAuthApi()
    renderApp('/', api)

    await screen.findByRole('heading', { name: 'Log in' })
    expect(api.me).not.toHaveBeenCalled()
  })

  it('treats an unreachable server as signed out', async () => {
    const api = createFakeAuthApi()
    api.refresh.mockResolvedValue(fail({ code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE }))
    renderApp('/', api)

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})

describe('ProtectedRoute', () => {
  it('redirects anonymous users from / to /login', async () => {
    renderApp('/')

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })

  it('preserves the requested location and returns there after logging in', async () => {
    const api = createFakeAuthApi()
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/orders?page=2#latest']}>
        <AuthProvider api={api}>
          <Routes>
            <Route element={<ProtectedRoute />}>
              <Route path="/orders" element={<LocationProbe />} />
            </Route>
            <Route element={<GuestRoute />}>
              <Route path="/login" element={<LoginPage />} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: 'Log in' })
    await user.type(screen.getByLabelText('Email'), testUser.email)
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByTestId('location')).toHaveTextContent('/orders?page=2#latest')
  })

  it('sends unknown routes to / (and from there to /login when signed out)', async () => {
    renderApp('/does-not-exist')

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})

describe('GuestRoute', () => {
  it.each(['/login', '/signup'])('redirects signed-in users from %s to /', async (route) => {
    renderApp(route, createSignedInAuthApi())

    expect(await screen.findByText(/Signed in as/)).toBeInTheDocument()
  })
})
