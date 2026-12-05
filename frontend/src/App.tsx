import { useState } from 'react'
import {
  type Assessment,
  type AssessmentState,
  type Completion,
  type DraftQuestion,
  type Drafts,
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
import { useSessionLifecycle } from './useSessionLifecycle'
import './App.css'

/**
 * The step and role follow from the server's state, never from the client;
 * only the role band names the person who still holds the device on a handoff.
 */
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

export default function App() {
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
  const {
    status,
    error,
    example,
    assessment,
    setAssessment,
    entered,
    enter,
    notice,
    generation,
    loadPending,
    writing,
    beginWrite,
    handleConflict,
    transition,
    refresh,
    reload,
    resetDisabled,
    startOver,
  } = useSessionLifecycle(() => {
    setProposal(null)
    setEditingSetup(false)
  })
  // A failed Start over, with the visit it was started from (see screenKey).
  const [resetFailure, setResetFailure] = useState<{
    visit: number
    error: unknown
  } | null>(null)

  function confirmStartOver() {
    const startedOn = visit.number
    startOver((caught) => setResetFailure({ visit: startedOn, error: caught }))
  }

  function showDrafts(
    created: Pick<Assessment, 'id' | 'revision'>,
    proposed: Drafts,
  ) {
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
    setAssessment((current) => current && { ...current, ...started })
  }

  function finishInterview(completion: Completion) {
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
            onStored={transition(setAssessment)}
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
          onContinue={() => enter(state)}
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
        onContinue={() => enter(state)}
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
      {status === 'ready' && (
        <RoleBand current={handoff && entered ? ROLE[entered] : role} />
      )}
      <div className="app-page">
        {status === 'ready' && <StepBar current={STEP[state]} />}
        <main className="app-main">
          <p role="status" className="live-status">
            {status === 'loading' ? 'Loading…' : notice}
          </p>
          {error !== null && (
            <ErrorAlert
              error={error}
              retryDisabled={loadPending}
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
            <ActionHostContext value={{ beginWrite, handleConflict, writing }}>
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
