import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { fail, NETWORK_ERROR_MESSAGE } from '../api/client.ts'
import { createSignedInAuthApi, renderApp, testUser } from '../test/renderApp.tsx'

describe('HomePage', () => {
  it('shows the signed-in email', async () => {
    renderApp('/', createSignedInAuthApi())

    expect(await screen.findByText(/Signed in as/)).toHaveTextContent(`Signed in as ${testUser.email}`)
  })

  it('logs out and returns the user to /login', async () => {
    const { user, api } = renderApp('/', createSignedInAuthApi())

    await user.click(await screen.findByRole('button', { name: 'Log out' }))

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
    expect(api.logout).toHaveBeenCalledOnce()
  })

  it('stays signed in and explains why when logout fails', async () => {
    const api = createSignedInAuthApi()
    api.logout.mockResolvedValue(fail({ code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE }))
    const { user } = renderApp('/', api)

    await user.click(await screen.findByRole('button', { name: 'Log out' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(NETWORK_ERROR_MESSAGE)
    expect(screen.getByText(/Signed in as/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Log out' })).toBeEnabled()
  })

  it('returns to /login when the session expires behind the scenes', async () => {
    const api = createSignedInAuthApi()
    renderApp('/', api)
    await screen.findByText(/Signed in as/)

    api.expireSession()

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})
