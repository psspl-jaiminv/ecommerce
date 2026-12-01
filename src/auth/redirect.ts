import type { Location } from 'react-router'

/** Router state that `ProtectedRoute` attaches when it sends a visitor to `/login`. */
export interface RedirectState {
  readonly from: Pick<Location, 'pathname' | 'search' | 'hash'>
}

export const HOME_PATH = '/'
export const LOGIN_PATH = '/login'
export const SIGNUP_PATH = '/signup'

const GUEST_PATHS: ReadonlySet<string> = new Set([LOGIN_PATH, SIGNUP_PATH])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/**
 * Where to go after signing in: the page the visitor originally asked for, or
 * home. Router state is untyped (it survives reloads via `history.state`), so
 * it is narrowed here rather than trusted.
 */
export function postLoginPath(state: unknown): string {
  if (!isRecord(state) || !isRecord(state.from)) return HOME_PATH
  const { pathname, search, hash } = state.from
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || GUEST_PATHS.has(pathname)) return HOME_PATH
  return `${pathname}${typeof search === 'string' ? search : ''}${typeof hash === 'string' ? hash : ''}`
}
