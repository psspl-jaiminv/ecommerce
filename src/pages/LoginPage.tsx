import { Link } from 'react-router'
import { SIGNUP_PATH } from '../auth/redirect.ts'
import { useAuth } from '../auth/useAuth.ts'
import { validateLogin } from '../auth/validation.ts'
import type { LoginValues } from '../auth/validation.ts'
import { AuthCard, FormAlert } from '../components/AuthCard.tsx'
import { FormField } from '../components/FormField.tsx'
import { AUTH_ERROR_MESSAGES } from '../forms/errorMessages.ts'
import { useForm } from '../forms/useForm.ts'

const initialValues: LoginValues = { email: '', password: '' }

/** On success `GuestRoute` moves the user on, to the page they came from or `/`. */
export function LoginPage() {
  const { login } = useAuth()
  const form = useForm({
    initialValues,
    validate: validateLogin,
    submit: login,
    messageForErrorCode: AUTH_ERROR_MESSAGES,
  })

  return (
    <AuthCard
      title="Log in"
      footer={
        <p>
          Don&apos;t have an account? <Link to={SIGNUP_PATH}>Sign up</Link>
        </p>
      }
    >
      <form className="auth-form" noValidate onSubmit={form.handleSubmit}>
        <FormAlert message={form.formError} />
        <FormField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={form.values.email}
          onValueChange={(value) => form.setValue('email', value)}
          error={form.fieldErrors.email}
        />
        <FormField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={form.values.password}
          onValueChange={(value) => form.setValue('password', value)}
          error={form.fieldErrors.password}
        />
        <button type="submit" disabled={form.submitting}>
          {form.submitting ? 'Logging in…' : 'Log in'}
        </button>
      </form>
    </AuthCard>
  )
}
