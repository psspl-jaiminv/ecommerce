/**
 * Holds the short-lived access token in memory only.
 *
 * It is deliberately never written to `localStorage`, `sessionStorage` or a
 * readable cookie, so a script injected into the page cannot pick it up from
 * storage. A page reload drops it; the session is then restored through the
 * `HttpOnly` refresh cookie (see `ApiClient.refresh`).
 */
export interface TokenStore {
  readonly get: () => string | undefined
  readonly set: (token: string) => void
  readonly clear: () => void
}

export function createTokenStore(): TokenStore {
  let token: string | undefined
  return {
    get: () => token,
    set: (next) => {
      token = next
    },
    clear: () => {
      token = undefined
    },
  }
}
