import { z } from 'zod'

const requestBody = { error: 'Request body must be a JSON object' }

/** Trimmed and lower-cased, so `Ada@Example.com` and `ada@example.com` are one account. */
const email = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .max(254, { error: 'Email must be at most 254 characters' })
  .pipe(z.email({ error: 'Enter a valid email address' }))

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

// Passwords are never trimmed: whitespace is part of the secret.
export const signupSchema = z.object(
  {
    email,
    password: z
      .string({ error: 'Password is required' })
      .min(PASSWORD_MIN_LENGTH, {
        error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
      })
      .max(PASSWORD_MAX_LENGTH, {
        error: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
      }),
  },
  requestBody,
)

export const loginSchema = z.object(
  {
    email,
    password: z
      .string({ error: 'Password is required' })
      .min(1, { error: 'Password is required' })
      .max(PASSWORD_MAX_LENGTH, {
        error: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
      }),
  },
  requestBody,
)

export type SignupInput = z.output<typeof signupSchema>
export type LoginInput = z.output<typeof loginSchema>
