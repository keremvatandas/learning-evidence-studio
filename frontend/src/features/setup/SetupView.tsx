import { useState } from 'react'
import {
  createAssessment,
  draftQuestions,
  type Assessment,
  type AssessmentInput,
  type Drafts,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { SourcePanel } from '../../components/SourcePanel'
import { ViewHeading } from '../../components/ViewHeading'
import { goalLabel } from '../../labels'
import { useAction } from '../../useAction'
import './SetupView.css'

interface Props {
  /** What to show: the example package or the stored assessment. */
  content: AssessmentInput
  /** The stored assessment, or null when it has not been created yet. */
  assessment: Assessment | null
  onDrafted: (assessment: Assessment, drafts: Drafts) => void
}

export function SetupView({ content, assessment, onDrafted }: Props) {
  // One id per setup: a retried create replays the same request.
  const [assessmentId] = useState(() => crypto.randomUUID())
  const { run, pending: busy, error } = useAction()

  function reviewDrafts() {
    // Drafts are proposals the server does not store; only creating writes.
    return run(
      async () => {
        const current =
          assessment ?? (await createAssessment(assessmentId, content))
        onDrafted(current, await draftQuestions(current.id, current.revision))
      },
      { changesState: assessment === null },
    )
  }

  return (
    <>
      <ViewHeading>Set up an assessment</ViewHeading>
      <p className="view-lead">
        Check the submission and the learning goals the student should
        demonstrate.
      </p>
      <div className="two-column">
        <section className="card" aria-labelledby="setup-title">
          <p className="eyebrow">Assignment</p>
          <h2 id="setup-title" className="card-title">
            {content.title}
          </h2>
          <h3 id="setup-goals" className="setup-goals-heading">
            Learning goals
          </h3>
          <ol className="setup-goals" aria-labelledby="setup-goals">
            {content.goals.map((goal, index) => (
              <li key={index} className="setup-goals__item">
                <span className="goal-badge">{goalLabel(index + 1)}</span>
                <p className="setup-goals__text">{goal.text}</p>
              </li>
            ))}
          </ol>
        </section>
        <SourcePanel
          filename={content.sourceFilename}
          text={content.sourceText}
        />
      </div>
      {error !== null && <ErrorAlert error={error} onRetry={reviewDrafts} />}
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={reviewDrafts}
        >
          Review question drafts
        </button>
        <p role="status" className="live-status">
          {busy ? 'Preparing question drafts…' : ''}
        </p>
      </div>
    </>
  )
}
