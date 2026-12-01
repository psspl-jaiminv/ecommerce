/**
 * Lines printed after a {@link ConfigError} at start-up, so a developer who ran
 * `npm run dev` without a `.env` knows how to fix it (otherwise Vite only shows
 * `ECONNREFUSED 127.0.0.1:3001` for every /api call).
 *
 * Static text only: it must never include values from the environment.
 */
const CONFIG_HELP_LINES = [
  'To fix this for local development:',
  '  - Copy .env.example to .env and fill in the required values (see README → Preview locally).',
  '  - JWT_SECRET: generate one with `openssl rand -base64 48`.',
  '  - DATABASE_URL: start Postgres with `npm run db:up` (e.g. POSTGRES_PORT=55433 if 5432 is busy), then run `npm run db:migrate`.',
] as const

/** A short, multi-line hint on how to supply the server's required configuration. */
export function configHelpHint(): string {
  return CONFIG_HELP_LINES.join('\n')
}
