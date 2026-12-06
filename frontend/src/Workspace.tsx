import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  ApiError,
  copyAssessmentForStudent,
  type Assessment,
  type AssessmentState,
  type Completion,
  type DraftQuestion,
  type Drafts,
  type InterviewStarted,
} from './api'
import { AppHeader } from './components/AppHeader'
import { ErrorAlert } from './components/ErrorAlert'
import { RoleBand, type Role } from './components/RoleBand'
import { StepBar, type Step } from './components/StepBar'
import { HandoffView } from './features/interview/HandoffView'
import { InterviewView } from './features/interview/InterviewView'
import { ReportView } from './features/report/ReportView'
import { QuestionReview } from './features/setup/QuestionReview'
import { SetupView } from './features/setup/SetupView'
import { StudentAccess } from './features/student/StudentAccess'
import { Link, navigate } from './router'
import { ActionHostContext, useAction } from './useAction'
import { useLeaveWarning } from './useLeaveWarning'
import { useSessionLifecycle } from './useSessionLifecycle'

/** The assessment step follows the server's state. */
const STEP: Record<AssessmentState, Step> = {
  setup: 1,
  interview: 2,
  review: 3,
}

interface Props {
  /** The assessment the address names; null for a new one not created yet. */
  assessmentId: string | null
  /** Names in the address an assessment this workspace created. */
  onCreated: (id: string) => void
}

/** One assessment on this device, from setup to the report. */
export function Workspace({ assessmentId, onCreated }: Props) {
  // Transient: drafts are proposals the server does not store, made for one
  // revision of one assessment (drafting does not change the revision). The
  // teacher edits `questions`; `drafted` is what the server proposed.
  const [proposal, setProposal] = useState<{
    id: string
    revision: number
    mode: Drafts['mode']
    aiAvailable: boolean
    drafted: DraftQuestion[]
    questions: DraftQuestion[]
  } | null>(null)
  // The teacher went back from the questions to the setup; they are kept.
  const [editingSetup, setEditingSetup] = useState(false)
  const [studentSessionActive, setStudentSessionActive] = useState(false)
  const pendingCopyId = useRef<string | null>(null)
  const {
    status,
    error,
    example,
    assessment,
    setAssessment,
    entered,
    enter,
    notice,
    loadPending,
    writing,
    beginWrite,
    handleConflict,
    transition,
    refresh,
    reload,
  } = useSessionLifecycle(assessmentId, () => {
    setProposal(null)
    setEditingSetup(false)
  })

  // Once created, the address names the assessment, so a reload or the same
  // address later opens it. Replaced, not pushed: Back returns to the dashboard.
  const createdId = assessmentId === null ? assessment?.id : undefined
  const nameCreated = useEffectEvent(onCreated)
  useEffect(() => {
    if (createdId !== undefined) nameCreated(createdId)
  }, [createdId])

  function showDrafts(
    created: Pick<Assessment, 'id' | 'revision'>,
    proposed: Drafts,
    replace = false,
  ) {
    setEditingSetup(false)
    // Questions already prepared for this revision keep the teacher's edits.
    setProposal((current) =>
      !replace &&
      current?.id === created.id &&
      current.revision === created.revision
        ? current
        : {
            id: created.id,
            revision: created.revision,
            mode: proposed.mode,
            aiAvailable: proposed.aiAvailable ?? false,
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

  async function copyForStudent(id: string) {
    const path = location.pathname
    const storageKey = `learning-evidence-studio:pending-copy:${id}`
    let copyId = pendingCopyId.current
    try {
      copyId ??= sessionStorage.getItem(storageKey)
    } catch {
      // The in-memory ID still covers retries when browser storage is unavailable.
    }
    copyId ??= crypto.randomUUID()
    pendingCopyId.current = copyId
    try {
      sessionStorage.setItem(storageKey, copyId)
    } catch {
      // In-memory retries remain safe for this view.
    }
    function clearPendingCopy() {
      pendingCopyId.current = null
      try {
        sessionStorage.removeItem(storageKey)
      } catch {
        // Storage may be unavailable throughout the request.
      }
    }
    try {
      const copied = await copyAssessmentForStudent(id, copyId)
      clearPendingCopy()
      if (location.pathname === path) navigate(`/assessments/${copied.id}`)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'copy_id_in_use')
        clearPendingCopy()
      throw error
    }
  }

  function onInterviewConflict(error: unknown) {
    if (error instanceof ApiError && error.code === 'student_session_active') {
      setStudentSessionActive(true)
      return true
    }
    return handleConflict(error)
  }

  // The views and the header's copy action share one host: writes count as in
  // flight, and a reset session or conflict reloads instead of failing.
  const host = { beginWrite, handleConflict: onInterviewConflict, writing }
  const copy = useAction(host)

  const state = assessment?.state ?? 'setup'
  const supervised = entered === 'interview'
  const role: Role = supervised && state !== 'setup' ? 'Student' : 'Teacher'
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
  const edited =
    drafts !== null && !sameQuestions(drafts.drafted, drafts.questions)
  useLeaveWarning(edited)

  function renderView() {
    if (state === 'setup') {
      if (assessment && drafts && reviewing) {
        return (
          <QuestionReview
            assessment={assessment}
            mode={drafts.mode}
            aiAvailable={drafts.aiAvailable}
            edited={edited}
            questions={drafts.questions}
            onGenerated={transition((generated) =>
              showDrafts(assessment, generated, true),
            )}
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
            editedQuestions={edited}
            onStored={transition(setAssessment)}
            onDrafted={transition((stored, drafted) =>
              showDrafts(stored, drafted, drafted.mode === 'ai'),
            )}
            onCreatedElsewhere={onCreated}
          />
        )
      )
    }
    if (!assessment) return null
    if (state === 'interview' && supervised && studentSessionActive) {
      return (
        <HandoffView
          heading="Hand the device back to your teacher"
          action="Open teacher controls"
          onContinue={() => {
            setStudentSessionActive(false)
            enter('setup')
            refresh()
          }}
        >
          A student session is currently active on another device. Your teacher
          can continue it here.
        </HandoffView>
      )
    }
    if (state === 'interview') {
      return supervised ? (
        <InterviewView
          assessment={assessment}
          onCompleted={transition(finishInterview)}
        />
      ) : (
        <StudentAccess
          id={assessment.id}
          hasAnswers={assessment.answers.length > 0}
          onRefresh={refresh}
          onSupervisedInterview={transition((current) => {
            setAssessment(current)
            enter('interview')
          })}
        />
      )
    }
    return supervised ? (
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
      <AppHeader>
        {/* Not on the student's screens: they still hold the device. */}
        {status !== 'loading' && role === 'Teacher' && (
          <>
            <Link to="/assessments" className="button button--secondary">
              Your assessments
            </Link>
            {assessment && state !== 'setup' && (
              <button
                type="button"
                className="button button--secondary"
                disabled={copy.pending || writing}
                onClick={() =>
                  void copy.run(() => copyForStudent(assessment.id))
                }
              >
                {copy.pending
                  ? 'Creating interview…'
                  : 'New interview for another student'}
              </button>
            )}
          </>
        )}
      </AppHeader>
      {status === 'ready' && <RoleBand current={role} />}
      <div className="app-page">
        {status === 'ready' && <StepBar current={STEP[state]} />}
        <main className="app-main" aria-busy={loadPending || writing}>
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
          {copy.error !== null && <ErrorAlert error={copy.error} />}
          {status === 'ready' && (
            <ActionHostContext value={host}>{renderView()}</ActionHostContext>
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
        q.difficulty === b[i].difficulty &&
        q.prompt === b[i].prompt &&
        q.lineStart === b[i].lineStart &&
        q.lineEnd === b[i].lineEnd,
    )
  )
}
