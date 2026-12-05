import { Fragment, useId } from 'react'
import type { ReportGoal, ReportQuestion, SavedReview } from '../../api'
import {
  FACTOR_LABELS,
  formatLines,
  formatTime,
  goalLabel,
  questionLabel,
} from '../../labels'
import { DecisionChip } from './DecisionChip'
import { DecisionForm } from './DecisionForm'
import './GoalCard.css'

/** The report's source panel, which an evidence item's line reference opens. */
export const SOURCE_PANEL_ID = 'report-source'

export interface Lines {
  start: number
  end: number
}

interface Props {
  assessmentId: string
  sourceFilename: string
  goal: ReportGoal
  onReviewSaved: (review: SavedReview) => void
  /** The teacher followed an evidence item to its lines in the source. */
  onShowLines: (lines: Lines) => void
}

/** Question ids are unique in the report, so the anchor is too. */
function evidenceId(questionId: string): string {
  return `evidence-${questionId}`
}

/** One learning goal: its evidence, the saved decision and the decision form. */
export function GoalCard({
  assessmentId,
  sourceFilename,
  goal,
  onReviewSaved,
  onShowLines,
}: Props) {
  const ids = useId()
  const { review } = goal
  const position = new Map(goal.questions.map((q) => [q.id, q.position]))

  return (
    <article className="card goal-card" aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className="card-title goal-card__title">
        <span className="goal-badge">{goalLabel(goal.position)}</span>{' '}
        {goal.text}
      </h2>

      <section
        className="goal-card__decision"
        aria-labelledby={`${ids}-decision`}
      >
        <h3 id={`${ids}-decision`} className="visually-hidden">
          Saved decision
        </h3>
        <p className="goal-card__decision-line">
          <DecisionChip decision={review.decision} />
          {review.decidedAt && (
            <span className="meta">
              Decided{' '}
              <time dateTime={review.decidedAt}>
                {formatTime(review.decidedAt)}
              </time>
            </span>
          )}
        </p>
        {review.citedQuestionIds.length > 0 && (
          <p className="goal-card__cited">
            Cited evidence:{' '}
            {review.citedQuestionIds.map((id, index) => (
              <Fragment key={id}>
                {index > 0 && ', '}
                <a href={`#${evidenceId(id)}`}>
                  {questionLabel(position.get(id) ?? 0)}
                </a>
              </Fragment>
            ))}
          </p>
        )}
        {review.note && (
          <p className="goal-card__note">
            <span className="goal-card__note-label">Teacher note:</span>{' '}
            {review.note}
          </p>
        )}
      </section>

      <h3 id={`${ids}-coverage`} className="goal-card__heading">
        Factor coverage
      </h3>
      <ul className="coverage-chips" aria-labelledby={`${ids}-coverage`}>
        {goal.coverage.map((item) => (
          <li key={item.questionId}>
            {FACTOR_LABELS[item.factor]} · {item.status ?? 'no answer'}
          </li>
        ))}
      </ul>

      <h3 className="goal-card__heading">Evidence</h3>
      <ol className="evidence-list">
        {goal.questions.map((question) => (
          <Evidence
            key={question.id}
            question={question}
            sourceFilename={sourceFilename}
            onShowLines={onShowLines}
          />
        ))}
      </ol>

      <DecisionForm
        assessmentId={assessmentId}
        goal={goal}
        onSaved={onReviewSaved}
      />
    </article>
  )
}

function Evidence({
  question,
  sourceFilename,
  onShowLines,
}: {
  question: ReportQuestion
  sourceFilename: string
  onShowLines: (lines: Lines) => void
}) {
  const { answer, lineStart: start, lineEnd: end } = question
  const lines = formatLines(start, end)
  return (
    // Focusable so a cited label's link lands here for keyboard users too.
    <li id={evidenceId(question.id)} tabIndex={-1} className="evidence">
      <p className="eyebrow">
        {questionLabel(question.position)} · {FACTOR_LABELS[question.factor]}
      </p>
      <p className="evidence__prompt">{question.prompt}</p>
      <p className="meta evidence__source">
        Source: {sourceFilename},{' '}
        <a
          href={`#${SOURCE_PANEL_ID}`}
          aria-label={`Show ${lines} in the source`}
          onClick={() => onShowLines({ start, end })}
        >
          {lines}
        </a>
      </p>
      {answer?.status === 'answered' && (
        <>
          <p className="evidence__label">
            {question.factor === 'application'
              ? 'Proposed change · not executed'
              : 'Original answer'}
          </p>
          <blockquote className="evidence__answer">{answer.text}</blockquote>
        </>
      )}
      {answer?.status === 'skipped' && (
        <p className="evidence__skipped">Skipped by student</p>
      )}
      {answer ? (
        <p className="meta evidence__time">
          Recorded{' '}
          <time dateTime={answer.answeredAt}>
            {formatTime(answer.answeredAt)}
          </time>
        </p>
      ) : (
        <p className="evidence__skipped">No answer recorded</p>
      )}
    </li>
  )
}
