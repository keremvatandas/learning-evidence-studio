import { useId, useState, type FormEvent } from 'react'
import {
  ApiError,
  saveReview,
  type ReportGoal,
  type ReviewInput,
  type SavedReview,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { FieldError } from '../../components/FieldError'
import { useAction } from '../../useAction'
import { useLeaveWarning } from '../../useLeaveWarning'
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
  const { run, pending: saving, error } = useAction()
  const [status, setStatus] = useState('')
  // Checked here before sending; the server checks everything else.
  const [missingDecision, setMissingDecision] = useState(false)
  const fieldError = missingDecision
    ? { field: 'decision' as const, message: 'Choose a decision.' }
    : toFieldError(error)

  // A choice that differs from the saved review is lost if the page is left.
  useLeaveWarning(
    decision !== (review.decision === 'pending' ? null : review.decision) ||
      note !== review.note ||
      cited.size !== review.citedQuestionIds.length ||
      review.citedQuestionIds.some((id) => !cited.has(id)),
  )

  const errorId = (field: Field) => `${ids}-${field}-error`
  const errorFor = (field: Field) =>
    fieldError?.field === field ? fieldError.message : null
  const describedBy = (field: Field) =>
    errorFor(field) ? errorId(field) : undefined

  // A later edit is not saved yet, so "Decision saved." no longer applies.
  function edited() {
    setStatus('')
  }

  function toggle(questionId: string) {
    edited()
    setCited((current) => {
      const next = new Set(current)
      if (!next.delete(questionId)) next.add(questionId)
      return next
    })
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setStatus('')
    setMissingDecision(decision === null)
    if (decision === null) return
    void run(async () => {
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
    })
  }

  return (
    <form className="decision-form" onSubmit={submit} noValidate>
      <h3 className="goal-card__heading">Record a decision</h3>
      <fieldset
        className="decision-form__group"
        role="radiogroup"
        disabled={saving}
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
              onChange={() => {
                edited()
                setMissingDecision(false)
                setDecision(choice)
              }}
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
        // Not disabled: focus and context stay while the save runs.
        readOnly={saving}
        aria-invalid={errorFor('note') !== null}
        aria-describedby={describedBy('note')}
        onChange={(event) => {
          edited()
          setNote(event.target.value)
        }}
      />
      <FieldError id={errorId('note')} message={errorFor('note')} />

      <fieldset
        className="decision-form__group"
        disabled={saving}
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

      {error !== null && fieldError === null && <ErrorAlert error={error} />}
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

/** The control a 422 belongs to, e.g. "citedQuestionIds.0" → the citations. */
function toFieldError(
  error: unknown,
): { field: Field; message: string } | null {
  if (!(error instanceof ApiError) || error.status !== 422 || !error.field) {
    return null
  }
  const field = error.field.split('.')[0]
  return field === 'decision' ||
    field === 'note' ||
    field === 'citedQuestionIds'
    ? { field, message: error.message }
    : null
}
