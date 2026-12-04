import { useId, useState, type FormEvent } from 'react'
import {
  ApiError,
  saveReview,
  type ReportGoal,
  type ReviewInput,
  type SavedReview,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { DECISION_LABELS, FACTOR_LABELS, questionLabel } from '../../labels'
import './DecisionForm.css'

type Field = 'decision' | 'note' | 'citedQuestionIds'
type Choice = ReviewInput['decision']

interface Props {
  assessmentId: string
  goal: ReportGoal
  onSaved: (review: SavedReview) => void
}

const CHOICES: Choice[] = ['sufficient', 'follow_up']

/** The teacher's decision on one goal, citing the goal's own questions. */
export function DecisionForm({ assessmentId, goal, onSaved }: Props) {
  const ids = useId()
  const { review } = goal
  const [decision, setDecision] = useState<Choice | null>(
    review.decision === 'pending' ? null : review.decision,
  )
  const [note, setNote] = useState(review.note)
  const [cited, setCited] = useState(() => new Set(review.citedQuestionIds))
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [fieldError, setFieldError] = useState<{
    field: Field
    message: string
  } | null>(null)
  const [error, setError] = useState<unknown>(null)

  const errorId = (field: Field) => `${ids}-${field}-error`
  const errorFor = (field: Field) =>
    fieldError?.field === field ? fieldError.message : null
  const describedBy = (field: Field) =>
    errorFor(field) ? errorId(field) : undefined

  function toggle(questionId: string) {
    setCited((current) => {
      const next = new Set(current)
      if (!next.delete(questionId)) next.add(questionId)
      return next
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setStatus('')
    setError(null)
    if (decision === null) {
      setFieldError({ field: 'decision', message: 'Choose a decision.' })
      return
    }
    setFieldError(null)
    setSaving(true)
    try {
      const saved = await saveReview(assessmentId, goal.id, {
        decision,
        note,
        // In question order, whatever order they were ticked in.
        citedQuestionIds: goal.questions
          .filter((q) => cited.has(q.id))
          .map((q) => q.id),
      })
      onSaved(saved)
      setStatus('Decision saved.')
    } catch (caught) {
      const field = toField(caught)
      if (field && caught instanceof ApiError) {
        setFieldError({ field, message: caught.message })
      } else {
        setError(caught)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="decision-form" onSubmit={submit} noValidate>
      <h3 className="goal-card__heading">Record a decision</h3>
      <fieldset
        className="decision-form__group"
        role="radiogroup"
        aria-describedby={describedBy('decision')}
      >
        <legend className="field-label">Decision</legend>
        {CHOICES.map((choice) => (
          <label key={choice} className="decision-form__option">
            <input
              type="radio"
              name={`${ids}-decision`}
              value={choice}
              checked={decision === choice}
              onChange={() => setDecision(choice)}
            />
            {DECISION_LABELS[choice]}
          </label>
        ))}
        <FieldError id={errorId('decision')} message={errorFor('decision')} />
      </fieldset>

      <label htmlFor={`${ids}-note`} className="field-label">
        Teacher note
      </label>
      <textarea
        id={`${ids}-note`}
        className="field-input"
        rows={3}
        maxLength={1000}
        value={note}
        aria-invalid={errorFor('note') !== null}
        aria-describedby={describedBy('note')}
        onChange={(event) => setNote(event.target.value)}
      />
      <FieldError id={errorId('note')} message={errorFor('note')} />

      <fieldset
        className="decision-form__group"
        aria-describedby={describedBy('citedQuestionIds')}
      >
        <legend className="field-label">Cite answers as evidence</legend>
        {goal.questions.map((question) => (
          <label key={question.id} className="decision-form__option">
            <input
              type="checkbox"
              checked={cited.has(question.id)}
              onChange={() => toggle(question.id)}
            />
            {questionLabel(question.position)} ·{' '}
            {FACTOR_LABELS[question.factor]} ·{' '}
            {question.answer?.status ?? 'no answer'}
          </label>
        ))}
        <FieldError
          id={errorId('citedQuestionIds')}
          message={errorFor('citedQuestionIds')}
        />
      </fieldset>

      {error !== null && <ErrorAlert error={error} />}
      <div className="actions">
        <button type="submit" className="button" disabled={saving}>
          Save decision
        </button>
        <p role="status" className="live-status">
          {saving ? 'Saving…' : status}
        </p>
      </div>
    </form>
  )
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  return message ? (
    <p id={id} className="field-error" role="alert">
      {message}
    </p>
  ) : null
}

/** Which control a 422 belongs to, e.g. "citedQuestionIds.0" → the citations. */
function toField(error: unknown): Field | null {
  if (!(error instanceof ApiError) || error.status !== 422 || !error.field) {
    return null
  }
  const field = error.field.split('.')[0]
  return field === 'decision' ||
    field === 'note' ||
    field === 'citedQuestionIds'
    ? field
    : null
}
