import { useEffect, useState, type FormEvent } from 'react'
import {
  ApiError,
  getSession,
  login,
  loginStudent,
  register,
  type Session,
} from '../../api'
import { AppHeader } from '../../components/AppHeader'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { navigate } from '../../router'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import './LoginView.css'

type Mode = 'signIn' | 'register'

const FIELDS = new Set(['email', 'password', 'code'])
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

function destination(session: Session): string | null {
  if (session.teacher) return '/assessments'
  return session.student ? '/student' : null
}

export function LoginView() {
  const [role, setRole] = useState<'teacher' | 'student'>('teacher')
  const [mode, setMode] = useState<Mode>('signIn')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [ready, setReady] = useState(false)
  const [registrationOpen, setRegistrationOpen] = useState(false)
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
        const path = destination(session)
        if (path) navigate(path, { replace: true })
        else {
          setRegistrationOpen(session.registrationOpen ?? true)
          setReady(true)
        }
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
      let session: Session
      try {
        session =
          role === 'student'
            ? await loginStudent(code.trim())
            : await (mode === 'signIn' ? login : register)(email, password)
      } catch (caught) {
        if (!(caught instanceof ApiError && caught.code === 'csrf_failed')) {
          throw caught
        }
        // Another tab signed in or out: take the current session's token.
        session = await getSession()
        if (!destination(session)) {
          throw new ApiError(
            403,
            'csrf_failed',
            'This page was out of date. Try again.',
          )
        }
      }
      const path = destination(session)
      if (!path)
        throw new ApiError(401, 'not_signed_in', 'Sign in to continue.')
      navigate(path, { replace: true })
    })
  }

  function chooseRole(next: 'teacher' | 'student') {
    setRole(next)
    setMode('signIn')
    setPassword('')
    setCode('')
    clearError()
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
              <ViewHeading>
                {role === 'student' ? 'Student sign in' : text.heading}
              </ViewHeading>
              <div className="actions" role="group" aria-label="Sign-in role">
                <button
                  type="button"
                  className={`button${role === 'teacher' ? '' : ' button--secondary'}`}
                  disabled={pending}
                  aria-pressed={role === 'teacher'}
                  onClick={() => chooseRole('teacher')}
                >
                  Teacher
                </button>
                <button
                  type="button"
                  className={`button${role === 'student' ? '' : ' button--secondary'}`}
                  disabled={pending}
                  aria-pressed={role === 'student'}
                  onClick={() => chooseRole('student')}
                >
                  Student
                </button>
              </div>
              <p className="view-lead">
                {role === 'student'
                  ? 'Enter the sign-in code from your teacher.'
                  : text.lead}
              </p>
              {role === 'student' ? (
                <form className="card login-form" onSubmit={submit}>
                  <div className="login-field">
                    <label className="field-label" htmlFor={fields.id('code')}>
                      Sign-in code
                    </label>
                    <input
                      className="field-input"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                      value={code}
                      readOnly={pending}
                      onChange={(event) => setCode(event.target.value)}
                      {...fields.control('code')}
                    />
                    {fields.errorBelow('code')}
                  </div>
                  {error !== null && !fields.shown && (
                    <ErrorAlert error={error} />
                  )}
                  <div className="actions">
                    <button className="button" disabled={pending}>
                      Sign in as student
                    </button>
                  </div>
                </form>
              ) : (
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
                    {registrationOpen && (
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
                    )}
                  </div>
                </form>
              )}
            </>
          )}
        </main>
      </div>
    </>
  )
}
