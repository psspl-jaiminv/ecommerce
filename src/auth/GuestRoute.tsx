import { Navigate, Outlet, useLocation } from 'react-router'
import { SessionLoading } from '../components/Spinner.tsx'
import { postLoginPath } from './redirect.ts'
import { useAuth } from './useAuth.ts'

/**
 * Layout route for `/login` and `/signup`. Signed-in users are sent on to the
 * page `ProtectedRoute` saved, or `/`. This is also what moves the user on
 * after a successful login or signup, so the pages need not navigate.
 */
export function GuestRoute() {
  const { state } = useAuth()
  const location = useLocation()
  switch (state.status) {
    case 'loading':
      return <SessionLoading />
    case 'authenticated':
      return <Navigate to={postLoginPath(location.state)} replace />
    case 'anonymous':
      return <Outlet />
  }
}
