// Port parsing for the Vite dev and preview servers (used by vite.config.ts).
// Kept free of Vite imports so it can be unit-tested on its own.

export const DEFAULT_WEB_PORT = 5173

const MAX_PORT = 65535

/**
 * Parses `WEB_PORT`. Unset or empty means the default; anything that is not a
 * whole number from 1 to 65535 throws, so a typo cannot silently start Vite on
 * an unexpected port (which would break the API's `APP_ORIGIN` CSRF check).
 */
export function parseWebPort(raw: string | undefined): number {
  const value = raw?.trim() ?? ''
  if (value === '') return DEFAULT_WEB_PORT

  const port = /^\d+$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new Error(`WEB_PORT must be a whole number from 1 to ${MAX_PORT}, got "${raw}"`)
  }
  return port
}
