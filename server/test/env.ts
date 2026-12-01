import { config as loadDotenv } from 'dotenv'
import { z } from 'zod'

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value)

const testEnvSchema = z.object({
  TEST_DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ protocol: /^postgres(ql)?$/, error: 'TEST_DATABASE_URL must be a postgres:// URL' })
      .optional(),
  ),
  DATABASE_URL: z.string().optional(),
  // Set to "true" in CI so a missing database fails the run instead of skipping tests.
  REQUIRE_TEST_DATABASE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),
})

/**
 * Returns the test database URL from the environment (or `.env`), or `undefined`
 * when none is configured; database-backed tests are then skipped.
 * Throws when the URL is invalid, when it equals `DATABASE_URL` (the suite truncates
 * tables), or when it is missing while `REQUIRE_TEST_DATABASE=true`.
 */
export function findTestDatabaseUrl(): string | undefined {
  loadDotenv({ quiet: true })
  const result = testEnvSchema.safeParse(process.env)
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join('\n'))
  }
  const { TEST_DATABASE_URL, DATABASE_URL, REQUIRE_TEST_DATABASE } = result.data
  if (TEST_DATABASE_URL === undefined) {
    if (REQUIRE_TEST_DATABASE === 'true') {
      throw new Error(
        'TEST_DATABASE_URL is required when REQUIRE_TEST_DATABASE=true (see .env.example)',
      )
    }
    return undefined
  }
  if (TEST_DATABASE_URL === DATABASE_URL) {
    throw new Error(
      'TEST_DATABASE_URL must differ from DATABASE_URL: the test suite truncates every table.',
    )
  }
  return TEST_DATABASE_URL
}
