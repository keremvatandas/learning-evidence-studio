import { useEffect, useRef, useState } from 'react'
import {
  ApiError,
  endSession,
  getAssessment,
  getExample,
  getSession,
  type Assessment,
  type AssessmentState,
  type Completion,
  type DraftQuestion,
  type Example,
  type InterviewStarted,
} from './api'
import { ErrorAlert } from './components/ErrorAlert'
import { RoleBand, type Role } from './components/RoleBand'
import { StepBar, type Step } from './components/StepBar'
import { HandoffView } from './features/interview/HandoffView'
import { InterviewView } from './features/interview/InterviewView'
import { ReportView } from './features/report/ReportView'
import { QuestionReview } from './features/setup/QuestionReview'
import { SetupView } from './features/setup/SetupView'
import { ActionHostContext } from './useAction'
import './App.css'

/** The step and role follow from the server's state, never from the client. */
const STEP: Record<AssessmentState, Step> = {
  setup: 1,
  interview: 2,
  review: 3,
}
const ROLE: Record<AssessmentState, Role> = {
  setup: 'Teacher',
  interview: 'Student',
  review: 'Teacher',
}

/** 409s that mean the client's picture of the assessment is out of date. */
const CONFLICT_CODES = new Set([
  'stale_revision',
  'invalid_state',
  'assessment_exists',
])
const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'
const SESSION_RESET_NOTICE =
  'This session was reset elsewhere, so this page now shows the current one.'

interface Start {
  assessment: Assessment | null
  example: Example | null
}

async function loadStart(): Promise<Start> {
  const session = await getSession()
  if (session.assessment) {
    return {
      assessment: await getAssessment(session.assessment.id),
      example: null,
    }
  }
  return { assessment: null, example: await getExample() }
}

export default function App() {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  // The last attempt whose load settled; until `attempt` has, a load is running.
  const [settledAttempt, setSettledAttempt] = useState(-1)
  const [error, setError] = useState<unknown>(null)
  const [example, setExample] = useState<Example | null>(null)
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  // Transient: drafts are proposals the server does not store, made for one
  // revision of one assessment (drafting does not change the revision).
  const [proposal, setProposal] = useState<{
    id: string
    revision: number
    drafts: DraftQuestion[]
  } | null>(null)
  // Transient: a handoff shows only right after its transition, never on reload.
  const [handoff, setHandoff] = useState(false)
  // Announced after a conflict made the app reload what the server holds.
  const [notice, setNotice] = useState('')
  // State-changing actions in flight; Start over waits for them.
  const [writes, setWrites] = useState(0)
  const [resetting, setResetting] = useState(false)
  const resettingRef = useRef(false)
  // A failed Start over, with the screen it was started from (see screenKey).
  const [resetFailure, setResetFailure] = useState<{
    screen: string
    error: unknown
  } | null>(null)
  // Bumped whenever the app reloads; responses from before are ignored.
  const [generation, setGeneration] = useState(0)
  const generationRef = useRef(0)
  // Counts view transitions (see transition()).
  const transitionsRef = useRef(0)

  useEffect(() => {
    let active = true
    // An in-place reload leaves the views usable. A transition applied before
    // it settles is newer than its result, so the result is dropped.
    const transitions = transitionsRef.current
    // Settled even when dropped; a load superseded by a newer attempt is not.
    const applies = () => {
      if (!active) return false
      setSettledAttempt(attempt)
      return transitions === transitionsRef.current
    }
    loadStart().then(
      (start) => {
        if (!applies()) return
        setAssessment(start.assessment)
        setExample(start.example)
        setHandoff(false)
        setError(null) // an earlier load may have failed
        setStatus('ready')
      },
      (caught: unknown) => {
        if (!applies()) return
        setError(caught)
        setStatus('error')
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  function newGeneration() {
    generationRef.current += 1
    setGeneration(generationRef.current)
  }

  /**
   * Wrap a view transition, which applies a fresh server response: it does
   * nothing once the app has reloaded, and it outdates an in-place load that
   * is still under way.
   */
  function transition<A extends unknown[]>(apply: (...args: A) => void) {
    const owner = generation
    return (...args: A) => {
      if (owner !== generationRef.current) return
      transitionsRef.current += 1
      apply(...args)
    }
  }

  function beginWrite() {
    setWrites((count) => count + 1)
    let ended = false
    return () => {
      if (ended) return
      ended = true
      setWrites((count) => count - 1)
    }
  }

  function reload() {
    newGeneration()
    setStatus('loading')
    setError(null)
    setNotice('')
    setAssessment(null)
    setExample(null)
    setProposal(null)
    setHandoff(false)
    setAttempt((count) => count + 1)
  }

  /**
   * Take over a failure only fresh server state resolves; nothing is resent.
   * A failure from an action started before the last reload needs nothing
   * more: that reload already brought the page up to date.
   */
  function handleConflict(caught: unknown): boolean {
    if (!(caught instanceof ApiError)) return false
    const sessionReset = caught.status === 403 && caught.code === 'csrf_failed'
    const conflict = caught.status === 409 && CONFLICT_CODES.has(caught.code)
    if (!sessionReset && !conflict) return false
    if (generation !== generationRef.current) return true
    if (sessionReset) {
      // Another tab reset the session: nothing of the old one may survive, so
      // reload everything (which also fetches the new token).
      reload()
      setNotice(SESSION_RESET_NOTICE) // after reload(), which clears it
    } else {
      // In place: views that still apply keep their unsaved input.
      newGeneration()
      setNotice(CONFLICT_NOTICE)
      setAttempt((count) => count + 1)
    }
    return true
  }

  async function startOver() {
    if (resettingRef.current) return
    resettingRef.current = true
    setResetting(true)
    const startedOn = screenKey
    try {
      await endSession()
      reload() // even late: the data is gone
    } catch (caught) {
      if (!handleConflict(caught)) {
        setResetFailure({ screen: startedOn, error: caught })
      }
    } finally {
      resettingRef.current = false
      setResetting(false)
    }
  }

  // While a load runs, the client may already hold the token of a session the
  // page does not show yet: a DELETE then would delete that session.
  const resetDisabled = resetting || writes > 0 || settledAttempt !== attempt

  function confirmStartOver() {
    if (resettingRef.current || resetDisabled) return
    if (
      window.confirm(
        'Start over? This deletes the assessment, its answers and decisions from this device.',
      )
    ) {
      void startOver()
    }
  }

  function showDrafts(created: Assessment, proposed: DraftQuestion[]) {
    setNotice('')
    setAssessment(created)
    setProposal({
      id: created.id,
      revision: created.revision,
      drafts: proposed,
    })
  }

  function startInterview(started: InterviewStarted) {
    setNotice('')
    setAssessment((current) => current && { ...current, ...started })
    setHandoff(true)
  }

  function finishInterview(completion: Completion) {
    setNotice('')
    setAssessment((current) => current && { ...current, ...completion })
    setHandoff(true)
  }

  const state = assessment?.state ?? 'setup'
  const role = ROLE[state]
  // Drafts apply only to the assessment and revision they were made for; any
  // other assessment, or a newer revision of it, needs new ones.
  const drafts =
    proposal !== null &&
    assessment?.id === proposal.id &&
    assessment.revision === proposal.revision
      ? proposal.drafts
      : null
  // What the shell shows. A failed Start over is shown only while this equals
  // the key from its click. Start over is offered only in a teacher state and
  // the state is part of the key, so a student screen never shows the failure.
  // Two parts are guards on that destructive retry that no current ordering
  // reaches; keep them anyway:
  // - `status` in the key: a load could only fail under a recorded failure if
  //   Start over could be clicked while that load ran, and it is disabled then.
  // - dropping the failure for good below: the key does not recur within one
  //   generation (transitions only move forward and an older load is dropped
  //   after any of them), so hiding alone would already do.
  const screenKey = [
    generation,
    status,
    assessment?.id ?? '',
    state,
    handoff,
    drafts !== null,
  ].join(':')
  if (resetFailure !== null && resetFailure.screen !== screenKey) {
    setResetFailure(null)
  }

  function renderView() {
    if (state === 'setup') {
      if (assessment && drafts) {
        return (
          <QuestionReview
            assessment={assessment}
            drafts={drafts}
            onApproved={transition(startInterview)}
          />
        )
      }
      const content = assessment ?? example
      return (
        content && (
          <SetupView
            content={content}
            assessment={assessment}
            onDrafted={transition((created, proposed) =>
              showDrafts(created, proposed.questions),
            )}
          />
        )
      )
    }
    if (!assessment) return null
    if (state === 'interview') {
      return handoff ? (
        <HandoffView
          heading="Hand the device to the student"
          action="Start interview"
          onContinue={() => setHandoff(false)}
        >
          The questions are approved. Pass the device to the student, who starts
          the interview.
        </HandoffView>
      ) : (
        <InterviewView
          assessment={assessment}
          onCompleted={transition(finishInterview)}
        />
      )
    }
    return handoff ? (
      <HandoffView
        heading="Hand the device back to your teacher"
        action="Open teacher review"
        onContinue={() => setHandoff(false)}
      >
        Thank you. Your answers are saved. Pass the device back to your teacher.
      </HandoffView>
    ) : (
      <ReportView assessmentId={assessment.id} />
    )
  }

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <p className="app-name">Learning Evidence Studio</p>
          {status === 'ready' && role === 'Teacher' && (
            <button
              type="button"
              className="button button--secondary"
              disabled={resetDisabled}
              onClick={confirmStartOver}
            >
              Start over
            </button>
          )}
        </div>
      </header>
      {status === 'ready' && <RoleBand current={role} />}
      <div className="app-page">
        {status === 'ready' && <StepBar current={STEP[state]} />}
        <main className="app-main">
          <p role="status" className="live-status">
            {status === 'loading' ? 'Loading…' : notice}
          </p>
          {error !== null && <ErrorAlert error={error} onRetry={reload} />}
          {resetFailure?.screen === screenKey && (
            <ErrorAlert
              error={resetFailure.error}
              retryDisabled={resetDisabled}
              // Retrying Start over deletes data, so it asks again.
              onRetry={confirmStartOver}
            />
          )}
          {status === 'ready' && (
            <ActionHostContext
              value={{ beginWrite, handleConflict, writing: writes > 0 }}
            >
              {renderView()}
            </ActionHostContext>
          )}
        </main>
      </div>
    </>
  )
}
