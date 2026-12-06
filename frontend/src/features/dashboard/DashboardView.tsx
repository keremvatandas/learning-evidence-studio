import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ApiError,
  deleteAssessment,
  getSession,
  listAssessments,
  logout,
  type AssessmentState,
  type AssessmentSummary,
  type Teacher,
} from '../../api'
import { AppHeader } from '../../components/AppHeader'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { formatTime, pluralize } from '../../labels'
import { Link, navigate } from '../../router'
import { useAction } from '../../useAction'
import './DashboardView.css'

const STATE_LABELS: Record<AssessmentState, string> = {
  setup: 'Setting up',
  interview: 'Interview in progress',
  review: 'In review',
}
const LIST = new Intl.ListFormat('en', { type: 'conjunction' })

/** The confirmation for deleting `summary`, naming what goes with it. */
export function deletePrompt(summary: AssessmentSummary): string {
  const counted = (
    [
      [summary.questionCount, 'question'],
      [summary.answerCount, 'answer'],
      [summary.decisionCount, 'decision'],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, noun]) => pluralize(count, noun))
  const lost = LIST.format(['learning goals', ...counted])
  return `Delete “${summary.title}”? This also deletes its ${lost}. You cannot undo this.`
}

interface Loaded {
  teacher: Teacher
  items: AssessmentSummary[]
}

/** The signed-in teacher with their assessments; null when nobody is signed in. */
async function load(): Promise<Loaded | null> {
  const session = await getSession()
  if (!session.teacher) return null
  return { teacher: session.teacher, items: await listAssessments() }
}

/** "Your assessments": open one, start a new one, delete one, sign out. */
export function DashboardView() {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState('')
  const { run, pending, error } = useAction()

  /** Shows what load() found; nobody signed in goes to sign in. */
  function show(result: Loaded | null) {
    if (result === null) {
      navigate('/login', { replace: true, force: true })
      return
    }
    setLoaded(result)
    setLoadError(null)
  }

  useEffect(() => {
    let active = true
    load().then(
      (result) => {
        if (active) show(result)
      },
      (caught: unknown) => {
        if (active) setLoadError(caught)
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  const reload = () => setAttempt((count) => count + 1)

  function remove(summary: AssessmentSummary) {
    if (!window.confirm(deletePrompt(summary))) return
    void run(async () => {
      try {
        await deleteAssessment(summary.id)
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'csrf_failed') {
          // Signed in or out elsewhere: show what this session holds now,
          // inside the action so nothing else runs on the stale list.
          show(await load())
          return
        }
        // 404: another tab deleted it already, which is what was asked for.
        if (!(caught instanceof ApiError && caught.status === 404)) throw caught
      }
      flushSync(() => {
        setLoaded(
          (current) =>
            current && {
              ...current,
              items: current.items.filter((item) => item.id !== summary.id),
            },
        )
        setNotice(`Deleted “${summary.title}”.`)
      })
      // The focused Delete button is gone; start again from the heading.
      document.querySelector<HTMLElement>('h1')?.focus()
    })
  }

  function signOut() {
    void run(async () => {
      try {
        await logout()
      } catch (caught) {
        if (!(caught instanceof ApiError && caught.code === 'csrf_failed')) {
          throw caught
        }
        // Another tab replaced the session: end the current one with its own
        // token, unless nobody is signed in any more.
        if ((await getSession()).teacher) await logout()
      }
      navigate('/login', { replace: true })
    })
  }

  return (
    <>
      <AppHeader>
        {loaded && (
          <button
            type="button"
            className="button button--secondary"
            disabled={pending}
            onClick={signOut}
          >
            Sign out
          </button>
        )}
      </AppHeader>
      <div className="app-page">
        <main className="app-main">
          <p role="status" className="live-status">
            {loaded === null && loadError === null ? 'Loading…' : notice}
          </p>
          {loadError !== null && (
            <ErrorAlert error={loadError} onRetry={reload} />
          )}
          {loaded && (
            <>
              <ViewHeading>Your assessments</ViewHeading>
              <p className="view-lead">
                Signed in as {loaded.teacher.email}. Open an assessment to carry
                on where it stands, or start a new one.
              </p>
              {error !== null && <ErrorAlert error={error} />}
              <div className="actions">
                <Link to="/assessments/new" className="button">
                  New assessment
                </Link>
              </div>
              {loaded.items.length === 0 ? (
                <p className="meta dashboard-empty">No assessments yet.</p>
              ) : (
                <ul className="dashboard-list" aria-label="Assessments">
                  {loaded.items.map((item) => (
                    <li key={item.id} className="card dashboard-item">
                      <div>
                        <Link
                          to={`/assessments/${item.id}`}
                          className="dashboard-item__title"
                        >
                          {item.title}
                        </Link>
                        <p className="meta">
                          {STATE_LABELS[item.state]} · created{' '}
                          {formatTime(item.createdAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={pending}
                        onClick={() => remove(item)}
                      >
                        Delete{' '}
                        <span className="visually-hidden">{item.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </main>
      </div>
    </>
  )
}
