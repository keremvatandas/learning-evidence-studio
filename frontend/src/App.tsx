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
  type Drafts,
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
import { useLeaveWarning } from './useLeaveWarning'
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
  // revision of one assessment (drafting does not change the revision). The
  // teacher edits `questions`; `drafted` is what the server proposed.
  const [proposal, setProposal] = useState<{
    id: string
    revision: number
    mode: Drafts['mode']
    drafted: DraftQuestion[]
    questions: DraftQuestion[]
  } | null>(null)
  // The teacher went back from the questions to the setup; they are kept.
  const [editingSetup, setEditingSetup] = useState(false)
  // The state the person at the device has entered. A handoff shows while the
  // server's state differs, however the page got there (a transition, or an
  // in-place reload after a conflict); a fresh load enters what it finds.
  const [entered, setEntered] = useState<AssessmentState | null>(null)
  // Announced after a conflict made the app reload what the server holds.
  const [notice, setNotice] = useState('')
  // State-changing actions in flight; Start over waits for them.
  const [writes, setWrites] = useState(0)
  const [resetting, setResetting] = useState(false)
  const resettingRef = useRef(false)
  // A failed Start over, with the visit it was started from (see screenKey).
  const [resetFailure, setResetFailure] = useState<{
    visit: number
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
        // Only a load with nothing entered yet; refresh() keeps what was.
        setEntered((current) => current ?? start.assessment?.state ?? 'setup')
        setError(null) // an earlier load may have failed
        setStatus('ready')
      },
      (caught: unknown) => {
        if (!applies()) return
        setError(caught)
        // A screen already shown stays, with its unsaved input; the alert
        // offers to load again in place. Only an empty page shows the error.
        setStatus((current) => (current === 'ready' ? current : 'error'))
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
    setEditingSetup(false)
    setEntered(null)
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
      refresh()
      setNotice(CONFLICT_NOTICE)
    }
    return true
  }

  /** Load again in place: views that still apply keep their unsaved input. */
  function refresh() {
    newGeneration()
    setAttempt((count) => count + 1)
  }

  async function startOver() {
    if (resettingRef.current) return
    resettingRef.current = true
    setResetting(true)
    const startedOn = visit.number
    try {
      await endSession()
      reload() // even late: the data is gone
    } catch (caught) {
      if (!handleConflict(caught)) {
        setResetFailure({ visit: startedOn, error: caught })
      }
    } finally {
      resettingRef.current = false
      setResetting(false)
    }
  }

  // While a load runs, the client may already hold the token of a session the
  // page does not show yet: a DELETE then would delete that session. The same
  // holds after an in-place load failed (`error` set while a screen shows)
  // until a load succeeds again.
  const resetDisabled =
    resetting || writes > 0 || settledAttempt !== attempt || error !== null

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

  function storeSetup(stored: Assessment) {
    setNotice('')
    setAssessment(stored)
  }

  function showDrafts(
    created: Pick<Assessment, 'id' | 'revision'>,
    proposed: Drafts,
  ) {
    setNotice('')
    setEditingSetup(false)
    // Questions already prepared for this revision keep the teacher's edits.
    setProposal((current) =>
      current?.id === created.id && current.revision === created.revision
        ? current
        : {
            id: created.id,
            revision: created.revision,
            mode: proposed.mode,
            drafted: proposed.questions,
            questions: proposed.questions,
          },
    )
  }

  function startInterview(started: InterviewStarted) {
    setNotice('')
    setAssessment((current) => current && { ...current, ...started })
  }

  function finishInterview(completion: Completion) {
    setNotice('')
    setAssessment((current) => current && { ...current, ...completion })
  }

  const state = assessment?.state ?? 'setup'
  const role = ROLE[state]
  // The device changes hands before the interview and before the review.
  const handoff = state !== 'setup' && state !== entered
  // Drafts apply only to the assessment and revision they were made for; any
  // other assessment, or a newer revision of it, needs new ones.
  const drafts =
    proposal !== null &&
    assessment?.id === proposal.id &&
    assessment.revision === proposal.revision &&
    state === 'setup'
      ? proposal
      : null
  const reviewing = drafts !== null && !editingSetup
  // Edited or added questions are lost if the page is left before approval.
  useLeaveWarning(
    drafts !== null && !sameQuestions(drafts.drafted, drafts.questions),
  )
  // A failed Start over shows only on the visit it was clicked on. `screenKey`
  // is derived from what the shell shows, so no change of screen is missed;
  // `visit` counts its changes and never repeats, so a screen that comes back
  // (Back to setup, then the questions again) is a new visit. Start over is
  // offered only on the teacher's own screens, so no student screen shows
  // the failure.
  // The count is adjusted during render, not in an effect: an effect would
  // let one painted frame show the previous visit's alert.
  const screenKey = [
    generation,
    status,
    assessment?.id ?? '',
    state,
    handoff,
    reviewing,
  ].join(':')
  const [visit, setVisit] = useState({ key: screenKey, number: 0 })
  if (visit.key !== screenKey) {
    setVisit({ key: screenKey, number: visit.number + 1 })
  }

  function renderView() {
    if (state === 'setup') {
      if (assessment && drafts && reviewing) {
        return (
          <QuestionReview
            assessment={assessment}
            mode={drafts.mode}
            questions={drafts.questions}
            onChange={(questions) =>
              setProposal((current) => current && { ...current, questions })
            }
            onApproved={transition(startInterview)}
            // The setup form opens fresh, showing the stored assessment.
            onBack={() => setEditingSetup(true)}
          />
        )
      }
      const content = assessment ?? example
      return (
        content && (
          <SetupView
            content={content}
            assessment={assessment}
            discardsQuestions={drafts !== null}
            onStored={transition(storeSetup)}
            onDrafted={transition(showDrafts)}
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
          onContinue={() => setEntered(state)}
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
        onContinue={() => setEntered(state)}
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
          {/* Not on a handoff: the student still holds the device there. */}
          {status === 'ready' && role === 'Teacher' && !handoff && (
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
          {error !== null && (
            <ErrorAlert
              error={error}
              retryDisabled={settledAttempt !== attempt}
              onRetry={status === 'ready' ? refresh : reload}
            />
          )}
          {resetFailure?.visit === visit.number && (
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

function sameQuestions(a: DraftQuestion[], b: DraftQuestion[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (q, i) =>
        q.goalId === b[i].goalId &&
        q.factor === b[i].factor &&
        q.prompt === b[i].prompt &&
        q.lineStart === b[i].lineStart &&
        q.lineEnd === b[i].lineEnd,
    )
  )
}
