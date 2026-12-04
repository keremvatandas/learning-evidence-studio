import { useState } from 'react'
import {
  approveQuestions,
  type Assessment,
  type DraftQuestion,
  type InterviewStarted,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import {
  FACTOR_LABELS,
  formatLines,
  goalLabel,
  pluralize,
  questionLabel,
} from '../../labels'
import './QuestionReview.css'

interface Props {
  assessment: Assessment
  drafts: DraftQuestion[]
  onApproved: (started: InterviewStarted) => void
}

export function QuestionReview({ assessment, drafts, onApproved }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const goalPosition = new Map(
    assessment.goals.map((goal) => [goal.id, goal.position]),
  )

  async function approve() {
    setBusy(true)
    setError(null)
    try {
      onApproved(
        await approveQuestions(assessment.id, assessment.revision, drafts),
      )
    } catch (caught) {
      setError(caught)
      setBusy(false)
    }
  }

  return (
    <>
      <ViewHeading>Review question drafts</ViewHeading>
      <p className="view-lead">
        Check each question’s learning goal and source lines before the student
        sees it.
      </p>
      <div className="two-column">
        <section className="card" aria-labelledby="drafts-title">
          <p className="eyebrow">Offline question set</p>
          <h2 id="drafts-title" className="card-title">
            Questions for this interview
          </h2>
          {drafts.length === 0 ? (
            <p>
              No question drafts are available for this assessment. Writing
              questions by hand is not available yet.
            </p>
          ) : (
            <ol className="draft-list" aria-label="Question drafts">
              {drafts.map((draft, index) => (
                <li key={index} className="draft-list__item">
                  <span className="draft-list__number">
                    {questionLabel(index + 1)}
                  </span>
                  <div>
                    <p className="draft-list__prompt">{draft.prompt}</p>
                    <p className="meta">
                      {FACTOR_LABELS[draft.factor]} ·{' '}
                      {goalLabel(goalPosition.get(draft.goalId) ?? 0)} · Source{' '}
                      {formatLines(draft.lineStart, draft.lineEnd)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
        <aside className="card" aria-labelledby="coverage-title">
          <h2 id="coverage-title" className="card-title">
            Goal coverage
          </h2>
          <ul className="coverage-list" aria-labelledby="coverage-title">
            {assessment.goals.map((goal) => (
              <li key={goal.id} className="coverage-list__item">
                <span className="goal-badge">{goalLabel(goal.position)}</span>
                <div>
                  <p className="coverage-list__goal">{goal.text}</p>
                  <p className="meta">
                    {pluralize(
                      drafts.filter((draft) => draft.goalId === goal.id).length,
                      'question',
                    )}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <p className="meta coverage-note">
            The student sees only the questions you approve.
          </p>
        </aside>
      </div>
      {error !== null && <ErrorAlert error={error} onRetry={approve} />}
      {drafts.length > 0 && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={approve}
          >
            Approve and start interview
          </button>
          <p role="status" className="live-status">
            {busy ? 'Starting the interview…' : ''}
          </p>
        </div>
      )}
    </>
  )
}
