import { useEffect, useState } from 'react'
import {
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
  const [error, setError] = useState<unknown>(null)
  const [example, setExample] = useState<Example | null>(null)
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  // Transient: drafts are proposals the server does not store.
  const [drafts, setDrafts] = useState<DraftQuestion[] | null>(null)
  // Transient: a handoff shows only right after its transition, never on reload.
  const [handoff, setHandoff] = useState(false)

  useEffect(() => {
    let active = true
    loadStart().then(
      (start) => {
        if (!active) return
        setAssessment(start.assessment)
        setExample(start.example)
        setStatus('ready')
      },
      (caught: unknown) => {
        if (!active) return
        setError(caught)
        setStatus('error')
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  function reload() {
    setStatus('loading')
    setError(null)
    setAssessment(null)
    setExample(null)
    setDrafts(null)
    setHandoff(false)
    setAttempt((current) => current + 1)
  }

  async function startOver() {
    try {
      await endSession()
      reload()
    } catch (caught) {
      setError(caught)
    }
  }

  function confirmStartOver() {
    if (
      window.confirm(
        'Start over? This deletes the assessment, its answers and decisions from this device.',
      )
    ) {
      void startOver()
    }
  }

  function showDrafts(created: Assessment, proposed: DraftQuestion[]) {
    setAssessment(created)
    setDrafts(proposed)
  }

  function startInterview(started: InterviewStarted) {
    setAssessment((current) => current && { ...current, ...started })
    setDrafts(null)
    setHandoff(true)
  }

  function finishInterview(completion: Completion) {
    setAssessment((current) => current && { ...current, ...completion })
    setHandoff(true)
  }

  const state = assessment?.state ?? 'setup'
  const role = ROLE[state]

  function renderView() {
    if (state === 'setup') {
      if (assessment && drafts) {
        return (
          <QuestionReview
            assessment={assessment}
            drafts={drafts}
            onApproved={startInterview}
          />
        )
      }
      const content = assessment ?? example
      return (
        content && (
          <SetupView
            content={content}
            assessment={assessment}
            onDrafted={(created, proposed) =>
              showDrafts(created, proposed.questions)
            }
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
        <InterviewView assessment={assessment} onCompleted={finishInterview} />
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
            {status === 'loading' ? 'Loading…' : ''}
          </p>
          {error !== null && (
            <ErrorAlert
              error={error}
              onRetry={status === 'error' ? reload : startOver}
            />
          )}
          {status === 'ready' && renderView()}
        </main>
      </div>
    </>
  )
}
