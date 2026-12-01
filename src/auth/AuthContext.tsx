import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { authApi as defaultAuthApi } from '../api/auth.ts'
import type { AuthApi, LoginInput, PublicUser, SignupInput } from '../api/auth.ts'
import type { Result } from '../api/client.ts'
import { AuthContext } from './authContextValue.ts'
import type { AuthContextValue, AuthState } from './authContextValue.ts'

interface AuthProviderProps {
  readonly children: ReactNode
  /** Defaults to the real HTTP client; tests inject a fake. */
  readonly api?: AuthApi
}

const anonymous: AuthState = { status: 'anonymous' }

/**
 * Silent refresh: the access token lives only in memory, so after a reload the
 * `HttpOnly` refresh cookie is traded for a new one before asking who we are.
 */
async function restoreSession(api: AuthApi): Promise<Result<PublicUser>> {
  const refreshed = await api.refresh()
  return refreshed.ok ? api.me() : refreshed
}

/** Restores the session on mount and owns the signed-in user. */
export function AuthProvider({ children, api = defaultAuthApi }: AuthProviderProps) {
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  useEffect(() => {
    let active = true
    const unsubscribe = api.onSessionExpired(() => {
      if (active) setState(anonymous)
    })
    void restoreSession(api).then((result) => {
      if (!active) return
      // Any failure (no session, server down) leaves the user signed out; the
      // login form then surfaces errors such as network failures itself.
      setState(result.ok ? { status: 'authenticated', user: result.data } : anonymous)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [api])

  const login = useCallback(
    async (input: LoginInput) => {
      const result = await api.login(input)
      if (result.ok) setState({ status: 'authenticated', user: result.data })
      return result
    },
    [api],
  )

  const signup = useCallback(
    async (input: SignupInput) => {
      const result = await api.signup(input)
      if (result.ok) setState({ status: 'authenticated', user: result.data })
      return result
    },
    [api],
  )

  const logout = useCallback(async () => {
    const result = await api.logout()
    if (result.ok) setState(anonymous)
    return result
  }, [api])

  const value = useMemo<AuthContextValue>(
    () => ({ state, login, signup, logout }),
    [state, login, signup, logout],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}
