import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import {
  ApiError,
  saveAnswer,
  type Answer,
  type AnswerStatus,
  type Goal,
  type Question,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { FACTOR_LABELS, goalLabel } from '../../labels'
import { useAction } from '../../useAction'

interface Props {
  assessmentId: string
  persistAnswer?: typeof saveAnswer
  question: Question
  goal: Goal
  /** The answer as it stands in the field, saved or not. */
  text: string
  onTextChange: (text: string) => void
  focusOnMount: boolean
  onSaved: (answer: Answer) => void
  /** Absent on the first question. */
  onPrevious?: () => void
}

/** One interview question: answer it, skip it or go back. */
export function QuestionStep({
  assessmentId,
  persistAnswer = saveAnswer,
  question,
  goal,
  text,
  onTextChange,
  focusOnMount,
  onSaved,
  onPrevious,
}: Props) {
  const [blank, setBlank] = useState(false)
  const { run, pending: saving, error } = useAction()
  // What the student asked for last; a retry repeats it with the current text.
  const [lastStatus, setLastStatus] = useState<AnswerStatus>('answered')
  const fieldError = blank
    ? 'Write an answer, or skip the question.'
    : textError(error)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const ids = useId()

  // In the commit, as ViewHeading does: never shown without focus.
  useLayoutEffect(() => {
    if (focusOnMount) headingRef.current?.focus()
  }, [focusOnMount])

  function save(status: AnswerStatus) {
    const isBlank = status === 'answered' && text.trim() === ''
    setBlank(isBlank)
    if (isBlank) return
    setLastStatus(status)
    const input = { status, text: status === 'answered' ? text : '' }
    void run(async () =>
      onSaved(await persistAnswer(assessmentId, question.id, input)),
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    save('answered')
  }

  return (
    <form onSubmit={submit} aria-labelledby={`${ids}-prompt`} noValidate>
      <div className="card">
        <p className="eyebrow">
          {goalLabel(goal.position)} · {FACTOR_LABELS[question.factor]}
        </p>
        <h2
          id={`${ids}-prompt`}
          ref={headingRef}
          tabIndex={-1}
          className="card-title"
        >
          {question.prompt}
        </h2>
        <p className="meta question-step__goal">Learning goal: {goal.text}</p>
        <label htmlFor={`${ids}-answer`} className="field-label">
          Your answer
        </label>
        <textarea
          id={`${ids}-answer`}
          className="field-input"
          rows={6}
          maxLength={4000}
          value={text}
          // Not disabled: focus and context stay while the save runs.
          readOnly={saving}
          aria-invalid={fieldError !== null}
          aria-describedby={fieldError ? `${ids}-error` : undefined}
          onChange={(event) => onTextChange(event.target.value)}
        />
        {fieldError && (
          <p id={`${ids}-error`} className="field-error" role="alert">
            {fieldError}
          </p>
        )}
      </div>
      {error !== null && fieldError === null && (
        <ErrorAlert error={error} onRetry={() => save(lastStatus)} />
      )}
      <div className="actions">
        <button type="submit" className="button" disabled={saving}>
          Save and continue
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={saving}
          onClick={() => save('skipped')}
        >
          Skip question
        </button>
        {onPrevious && (
          <button
            type="button"
            className="button button--secondary question-step__previous"
            disabled={saving}
            onClick={onPrevious}
          >
            Previous
          </button>
        )}
        <p role="status" className="live-status">
          {saving ? 'Saving…' : ''}
        </p>
      </div>
    </form>
  )
}

/** The server's message when it rejected the answer text itself. */
function textError(error: unknown): string | null {
  return error instanceof ApiError &&
    error.status === 422 &&
    error.field === 'text'
    ? error.message
    : null
}
