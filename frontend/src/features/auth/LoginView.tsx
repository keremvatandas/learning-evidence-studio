import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, getSession, login, register } from '../../api'
import { AppHeader } from '../../components/AppHeader'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { navigate } from '../../router'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import './LoginView.css'

type Mode = 'signIn' | 'register'

const FIELDS = new Set(['email', 'password'])
const TEXT: Record<
  Mode,
  { heading: string; lead: string; submit: string; other: string }
> = {
  signIn: {
    heading: 'Sign in',
    lead: 'Sign in to see your assessments.',
    submit: 'Sign in',
    other: 'Create an account',
  },
  register: {
    heading: 'Create an account',
    lead: 'Use your email address and a password of at least 8 characters. Nothing is sent to the address.',
    submit: 'Create account',
    other: 'Sign in instead',
  },
}

/** Sign in, or create a teacher account; either opens "Your assessments". */
export function LoginView() {
  const [mode, setMode] = useState<Mode>('signIn')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const { run, pending, error, clearError } = useAction()
  const fields = useFieldErrors(error, (field) => FIELDS.has(field))
  const text = TEXT[mode]

  // Signing in needs the session's CSRF token; a signed-in teacher goes on.
  useEffect(() => {
    let active = true
    getSession().then(
      (session) => {
        if (!active) return
        if (session.teacher) navigate('/assessments', { replace: true })
        else setReady(true)
      },
      (caught: unknown) => {
        if (active) setLoadError(caught)
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  function submit(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      try {
        await (mode === 'signIn' ? login : register)(email, password)
      } catch (caught) {
        if (!(caught instanceof ApiError && caught.code === 'csrf_failed')) {
          throw caught
        }
        // Another tab signed in or out: take the current session's token.
        const session = await getSession()
        if (!session.teacher) {
          throw new ApiError(
            403,
            'csrf_failed',
            'This page was out of date. Try again.',
          )
        }
      }
      navigate('/assessments', { replace: true })
    })
  }

  return (
    <>
      <AppHeader />
      <div className="app-page">
        <main className="app-main">
          <p role="status" className="live-status">
            {!ready && loadError === null ? 'Loading…' : ''}
          </p>
          {loadError !== null && (
            <ErrorAlert
              error={loadError}
              onRetry={() => {
                setLoadError(null)
                setAttempt((count) => count + 1)
              }}
            />
          )}
          {ready && (
            <>
              <ViewHeading>{text.heading}</ViewHeading>
              <p className="view-lead">{text.lead}</p>
              <form className="card login-form" onSubmit={submit} noValidate>
                <div className="login-field">
                  <label htmlFor={fields.id('email')} className="field-label">
                    Email
                  </label>
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    readOnly={pending}
                    className="field-input"
                    {...fields.control('email')}
                  />
                  {fields.errorBelow('email')}
                </div>
                <div className="login-field">
                  <label
                    htmlFor={fields.id('password')}
                    className="field-label"
                  >
                    Password
                  </label>
                  <input
                    type="password"
                    name="password"
                    autoComplete={
                      mode === 'signIn' ? 'current-password' : 'new-password'
                    }
                    required
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    readOnly={pending}
                    className="field-input"
                    {...fields.control('password')}
                  />
                  {fields.errorBelow('password')}
                </div>
                {error !== null && !fields.shown && (
                  <ErrorAlert error={error} />
                )}
                <div className="actions">
                  <button type="submit" className="button" disabled={pending}>
                    {text.submit}
                  </button>
                  <button
                    type="button"
                    className="button button--secondary"
                    disabled={pending}
                    onClick={() => {
                      clearError()
                      setMode(mode === 'signIn' ? 'register' : 'signIn')
                    }}
                  >
                    {text.other}
                  </button>
                </div>
              </form>
            </>
          )}
        </main>
      </div>
    </>
  )
}
