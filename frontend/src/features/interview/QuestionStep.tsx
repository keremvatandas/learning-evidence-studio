import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  saveAnswer,
  type Answer,
  type AnswerInput,
  type Goal,
  type Question,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { FACTOR_LABELS, goalLabel } from '../../labels'

interface Props {
  assessmentId: string
  question: Question
  goal: Goal
  saved: Answer | undefined
  focusOnMount: boolean
  onSaved: (answer: Answer) => void
  /** Absent on the first question. */
  onPrevious?: () => void
}

/** One interview question: answer it, skip it or go back. */
export function QuestionStep({
  assessmentId,
  question,
  goal,
  saved,
  focusOnMount,
  onSaved,
  onPrevious,
}: Props) {
  const [text, setText] = useState(saved?.text ?? '')
  const [blank, setBlank] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [lastAttempt, setLastAttempt] = useState<AnswerInput | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const ids = useId()

  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus()
  }, [focusOnMount])

  async function save(input: AnswerInput) {
    setSaving(true)
    setError(null)
    setLastAttempt(input)
    try {
      onSaved(await saveAnswer(assessmentId, question.id, input))
    } catch (caught) {
      setError(caught)
      setSaving(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const isBlank = text.trim() === ''
    setBlank(isBlank)
    if (!isBlank) void save({ status: 'answered', text })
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
          aria-invalid={blank}
          aria-describedby={blank ? `${ids}-error` : undefined}
          onChange={(event) => setText(event.target.value)}
        />
        {blank && (
          <p id={`${ids}-error`} className="field-error" role="alert">
            Write an answer, or skip the question.
          </p>
        )}
      </div>
      {error !== null && lastAttempt && (
        <ErrorAlert error={error} onRetry={() => save(lastAttempt)} />
      )}
      <div className="actions">
        <button type="submit" className="button" disabled={saving}>
          Save and continue
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={saving}
          onClick={() => save({ status: 'skipped', text: '' })}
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
