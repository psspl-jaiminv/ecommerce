import { Navigate, Outlet, useLocation } from 'react-router'
import { SessionLoading } from '../components/Spinner.tsx'
import { LOGIN_PATH } from './redirect.ts'
import type { RedirectState } from './redirect.ts'
import { useAuth } from './useAuth.ts'

/**
 * Layout route for pages that need a signed-in user. Anonymous visitors go to
 * `/login`, carrying the page they asked for so they return to it afterwards.
 */
export function ProtectedRoute() {
  const { state } = useAuth()
  const location = useLocation()
  switch (state.status) {
    case 'loading':
      return <SessionLoading />
    case 'anonymous': {
      const redirect: RedirectState = {
        from: { pathname: location.pathname, search: location.search, hash: location.hash },
      }
      return <Navigate to={LOGIN_PATH} replace state={redirect} />
    }
    case 'authenticated':
      return <Outlet />
  }
}
