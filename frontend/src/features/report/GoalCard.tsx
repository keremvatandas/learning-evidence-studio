import { useId } from 'react'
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

interface Props {
  assessmentId: string
  sourceFilename: string
  goal: ReportGoal
  onReviewSaved: (review: SavedReview) => void
}

/** One learning goal: its evidence, the saved decision and the decision form. */
export function GoalCard({
  assessmentId,
  sourceFilename,
  goal,
  onReviewSaved,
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
            {review.citedQuestionIds
              .map((id) => questionLabel(position.get(id) ?? 0))
              .join(', ')}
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
}: {
  question: ReportQuestion
  sourceFilename: string
}) {
  const { answer } = question
  return (
    <li className="evidence">
      <p className="eyebrow">
        {questionLabel(question.position)} · {FACTOR_LABELS[question.factor]}
      </p>
      <p className="evidence__prompt">{question.prompt}</p>
      <p className="meta evidence__source">
        Source: {sourceFilename},{' '}
        {formatLines(question.lineStart, question.lineEnd)}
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
