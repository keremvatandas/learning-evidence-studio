import type { ReactNode } from 'react'
import type { Difficulty, DraftQuestion, Factor, Goal } from '../../api'
import {
  DIFFICULTY_LABELS,
  FACTOR_LABELS,
  goalLabel,
  questionLabel,
} from '../../labels'
import type { FieldErrors } from '../../useFieldErrors'

interface Props {
  index: number
  question: DraftQuestion
  goals: Goal[]
  /** The source's last line number: the highest a range may reach. */
  lastLine: number
  locked: boolean
  fields: FieldErrors
  onChange: (question: DraftQuestion) => void
  onRemove: () => void
  onFocus: () => void
}

/** One editable question; its controls are keyed by the server's field paths. */
export function QuestionCard({
  index,
  question,
  goals,
  lastLine,
  locked,
  fields,
  onChange,
  onRemove,
  onFocus,
}: Props) {
  const label = questionLabel(index + 1)
  const key = (name: keyof DraftQuestion) => `questions.${index}.${name}`
  const set = (change: Partial<DraftQuestion>) =>
    onChange({ ...question, ...change })

  function field(name: keyof DraftQuestion, text: string, input: ReactNode) {
    return (
      <div className={`question-card__field question-card__field--${name}`}>
        <label htmlFor={fields.id(key(name))} className="field-label">
          {text}
        </label>
        {input}
        {fields.errorBelow(key(name))}
      </div>
    )
  }

  function lineInput(name: 'lineStart' | 'lineEnd') {
    const value = question[name]
    return (
      <input
        type="number"
        required
        min={1}
        max={lastLine}
        inputMode="numeric"
        className="field-input"
        readOnly={locked}
        // An emptied field stays NaN, which blocks approval until it is filled.
        value={Number.isNaN(value) ? '' : value}
        onChange={(event) =>
          set({
            [name]:
              event.target.value === '' ? NaN : Number(event.target.value),
          })
        }
        {...fields.control(key(name))}
      />
    )
  }

  return (
    <li className="question-card">
      {/* Focus anywhere in the card shows its lines in the source. */}
      <fieldset className="question-card__fields" onFocus={onFocus}>
        <legend className="question-card__label">{label}</legend>
        {field(
          'goalId',
          'Learning goal',
          <select
            required
            className="field-input question-card__select"
            disabled={locked}
            value={question.goalId}
            onChange={(event) => set({ goalId: event.target.value })}
            {...fields.control(key('goalId'))}
          >
            {goals.map((goal) => (
              <option key={goal.id} value={goal.id}>
                {`${goalLabel(goal.position)} · ${goal.text}`}
              </option>
            ))}
          </select>,
        )}
        {field(
          'factor',
          'Factor',
          <select
            required
            className="field-input"
            disabled={locked}
            value={question.factor}
            onChange={(event) => set({ factor: event.target.value as Factor })}
            {...fields.control(key('factor'))}
          >
            {Object.entries(FACTOR_LABELS).map(([factor, text]) => (
              <option key={factor} value={factor}>
                {text}
              </option>
            ))}
          </select>,
        )}
        {field(
          'difficulty',
          'Difficulty',
          <select
            className="field-input"
            disabled={locked}
            value={question.difficulty ?? ''}
            onChange={(event) => {
              const difficulty = event.target.value as Difficulty | ''
              set({ difficulty: difficulty || undefined })
            }}
            {...fields.control(key('difficulty'))}
          >
            <option value="">Unspecified</option>
            {Object.entries(DIFFICULTY_LABELS).map(([difficulty, text]) => (
              <option key={difficulty} value={difficulty}>
                {text}
              </option>
            ))}
          </select>,
        )}
        {field(
          'prompt',
          'Question',
          <textarea
            required
            rows={3}
            maxLength={500}
            className="field-input"
            readOnly={locked}
            value={question.prompt}
            onChange={(event) => set({ prompt: event.target.value })}
            {...fields.control(key('prompt'))}
          />,
        )}
        {field('lineStart', 'First line', lineInput('lineStart'))}
        {field('lineEnd', 'Last line', lineInput('lineEnd'))}
        <button
          type="button"
          className="button button--secondary question-card__remove"
          disabled={locked}
          aria-label={`Remove ${label}`}
          onClick={onRemove}
        >
          Remove
        </button>
      </fieldset>
    </li>
  )
}
