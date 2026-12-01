import { loadConfig, type Config } from '../src/config.js'

/** A syntactically valid secret for tests only; never use it anywhere else. */
export const TEST_JWT_SECRET = 'test-only-jwt-secret-0123456789abcdef'

/**
 * Builds a {@link Config} for tests that do not need a real `DATABASE_URL`
 * (they inject their own `db`). `env` overrides any variable.
 */
export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: 'postgres://unused@localhost/unused',
    NODE_ENV: 'test',
    JWT_SECRET: TEST_JWT_SECRET,
    ...env,
  })
}
