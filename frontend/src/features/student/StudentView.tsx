import { useEffect, useState } from 'react'
import {
  ApiError,
  completeStudentInterview,
  getSession,
  getStudentAssessment,
  logout,
  saveStudentAnswer,
  type Assessment,
} from '../../api'
import { AppHeader } from '../../components/AppHeader'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { LEAVE_PROMPT, navigate } from '../../router'
import { ActionHostContext, useAction } from '../../useAction'
import { hasUnsavedChanges } from '../../useLeaveWarning'
import { InterviewView } from '../interview/InterviewView'

function authorizationError(caught: unknown) {
  return (
    caught instanceof ApiError &&
    ['not_signed_in', 'csrf_failed'].includes(caught.code)
  )
}

export function StudentView() {
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const { run, pending, error } = useAction()

  useEffect(() => {
    let active = true
    async function load() {
      const session = await getSession()
      if (!active) return
      if (!session.student) {
        navigate(session.teacher ? '/assessments' : '/login', {
          replace: true,
          force: true,
        })
        return
      }
      const loaded = await getStudentAssessment()
      if (active) setAssessment(loaded)
    }
    void load().catch((caught: unknown) => {
      if (!active) return
      if (authorizationError(caught))
        navigate('/login', { replace: true, force: true })
      else setLoadError(caught)
    })
    return () => {
      active = false
    }
  }, [attempt])

  function refresh() {
    setLoadError(null)
    setAssessment(null)
    setAttempt((count) => count + 1)
  }

  function handleConflict(caught: unknown): boolean {
    if (authorizationError(caught)) {
      navigate('/login', { replace: true, force: true })
      return true
    }
    if (
      caught instanceof ApiError &&
      ['invalid_state', 'stale_revision'].includes(caught.code)
    ) {
      refresh()
      return true
    }
    return false
  }

  function signOut() {
    if (hasUnsavedChanges() && !window.confirm(LEAVE_PROMPT)) return
    void run(async () => {
      try {
        await logout()
      } catch (caught) {
        if (!authorizationError(caught)) throw caught
      }
      navigate('/login', { replace: true, force: true })
    })
  }

  return (
    <>
      <AppHeader>
        {assessment && (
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
          {assessment === null && loadError === null && (
            <p role="status">Loading…</p>
          )}
          {loadError !== null && (
            <ErrorAlert error={loadError} onRetry={refresh} />
          )}
          {error !== null && <ErrorAlert error={error} onRetry={signOut} />}
          {assessment?.state === 'interview' && (
            <ActionHostContext
              value={{
                handleConflict,
                beginWrite: () => () => {},
                writing: false,
              }}
            >
              <InterviewView
                assessment={assessment}
                persistAnswer={(_, questionId, input) =>
                  saveStudentAnswer(questionId, input)
                }
                submitInterview={(_, revision) =>
                  completeStudentInterview(revision)
                }
                onCompleted={(completion) =>
                  setAssessment(
                    (current) => current && { ...current, ...completion },
                  )
                }
              />
            </ActionHostContext>
          )}
          {assessment?.state === 'review' && (
            <>
              <ViewHeading>Interview submitted</ViewHeading>
              <p className="view-lead">
                Your answers have been sent to your teacher.
              </p>
            </>
          )}
        </main>
      </div>
    </>
  )
}
