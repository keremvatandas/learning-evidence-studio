import { useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  createAssessment,
  draftQuestions,
  saveSetup,
  type Assessment,
  type AssessmentInput,
  type Drafts,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { SourcePanel } from '../../components/SourcePanel'
import { ViewHeading } from '../../components/ViewHeading'
import { goalLabel } from '../../labels'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import { useLeaveWarning } from '../../useLeaveWarning'
import './SetupView.css'

const MAX_GOALS = 3
const FIELDS = new Set(['title', 'sourceFilename', 'sourceText'])

interface Props {
  /**
   * The form's first values: the example package or the stored assessment.
   * Later changes are ignored, so an in-place reload keeps what was typed.
   */
  content: AssessmentInput
  /** The stored assessment, or null when it has not been created yet. */
  assessment: Assessment | null
  /** True when questions prepared for the stored setup would be discarded. */
  discardsQuestions?: boolean
  /** The assessment as stored by a create or a setup save, right away. */
  onStored: (assessment: Assessment) => void
  /** Drafts for the stored revision of the assessment. */
  onDrafted: (
    drafted: Pick<Assessment, 'id' | 'revision'>,
    drafts: Drafts,
  ) => void
}

export function SetupView({
  content,
  assessment,
  discardsQuestions = false,
  onStored,
  onDrafted,
}: Props) {
  // One id per setup: a retried create replays the same request.
  const [assessmentId] = useState(() => crypto.randomUUID())
  const [initial] = useState<AssessmentInput>(() => ({
    title: content.title,
    sourceFilename: content.sourceFilename,
    sourceText: content.sourceText,
    goals: content.goals.map(({ text }) => ({ text })),
  }))
  const [form, setForm] = useState(initial)
  const [step, setStep] = useState('')
  const { run, pending: busy, error, clearError } = useAction()
  const fields = useFieldErrors(
    error,
    (field) =>
      FIELDS.has(field) ||
      Number(/^goals\.(\d+)\.text$/.exec(field)?.[1]) < form.goals.length,
  )
  useLeaveWarning(!sameSetup(assessment ?? initial, form))

  /** A text control: labelled, tied to its error, read-only while working. */
  const control = (key: string) => ({
    ...fields.control(key),
    className: 'field-input',
    readOnly: busy, // not disabled: focus and context stay while it runs
  })

  function update(change: Partial<AssessmentInput>) {
    setForm((current) => ({ ...current, ...change }))
  }

  function setGoal(index: number, text: string) {
    setForm((current) => ({
      ...current,
      goals: current.goals.map((goal, i) => (i === index ? { text } : goal)),
    }))
  }

  /** Change the goals, then focus the goal field at `focusIndex`. */
  function changeGoals(goals: AssessmentInput['goals'], focusIndex: number) {
    clearError() // a goal error names a position that has just moved
    flushSync(() => update({ goals }))
    document.getElementById(fields.id(`goals.${focusIndex}.text`))?.focus()
  }

  function submit(event?: FormEvent) {
    event?.preventDefault()
    const input = form
    void run(
      async () => {
        setStep('Saving the setup…')
        // Each stored result goes to the shell at once: if drafting then
        // fails, a retry starts from it instead of writing again.
        let current = assessment
        if (current === null) {
          current = await createAssessment(assessmentId, input)
          onStored(current)
        }
        // A replayed create returns what was stored first, maybe not this.
        if (!sameSetup(current, input)) {
          current = await saveSetup(current.id, current.revision, input)
          onStored(current)
        }
        setStep('Preparing question drafts…')
        const { id, revision } = current
        onDrafted({ id, revision }, await draftQuestions(id, revision))
      },
      { changesState: assessment === null || !sameSetup(assessment, input) },
    )
  }

  return (
    <>
      <ViewHeading>Set up an assessment</ViewHeading>
      <p className="view-lead">
        Edit the submission and the learning goals the student should
        demonstrate.
      </p>
      <form onSubmit={submit} noValidate>
        <div className="two-column">
          <section className="card" aria-labelledby={fields.id('heading')}>
            <h2 id={fields.id('heading')} className="card-title">
              Assignment
            </h2>
            <div className="setup-field">
              <label htmlFor={fields.id('title')} className="field-label">
                Title
              </label>
              <input
                type="text"
                required
                maxLength={120}
                value={form.title}
                onChange={(event) => update({ title: event.target.value })}
                {...control('title')}
              />
              {fields.errorBelow('title')}
            </div>
            <div className="setup-field">
              <label
                htmlFor={fields.id('sourceFilename')}
                className="field-label"
              >
                File name
              </label>
              <input
                type="text"
                required
                maxLength={120}
                spellCheck={false}
                value={form.sourceFilename}
                onChange={(event) =>
                  update({ sourceFilename: event.target.value })
                }
                {...control('sourceFilename')}
              />
              {fields.errorBelow('sourceFilename')}
            </div>
            <div className="setup-field">
              <label htmlFor={fields.id('sourceText')} className="field-label">
                Source text
              </label>
              <textarea
                required
                rows={8}
                spellCheck={false}
                value={form.sourceText}
                onChange={(event) => update({ sourceText: event.target.value })}
                {...control('sourceText')}
                className="field-input setup-source"
              />
              {fields.errorBelow('sourceText')}
            </div>
            <fieldset className="setup-goals-group">
              <legend className="field-label">Learning goals</legend>
              <ol className="setup-goals">
                {form.goals.map((goal, index) => (
                  <li key={index} className="setup-goals__item">
                    <label
                      htmlFor={fields.id(`goals.${index}.text`)}
                      className="goal-badge"
                    >
                      {goalLabel(index + 1)}
                    </label>
                    <div>
                      <textarea
                        required
                        rows={3}
                        maxLength={250}
                        value={goal.text}
                        onChange={(event) => setGoal(index, event.target.value)}
                        {...control(`goals.${index}.text`)}
                      />
                      {fields.errorBelow(`goals.${index}.text`)}
                    </div>
                    {form.goals.length > 1 && (
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={busy}
                        aria-label={`Remove ${goalLabel(index + 1)}`}
                        onClick={() =>
                          changeGoals(
                            form.goals.filter((_, i) => i !== index),
                            Math.min(index, form.goals.length - 2),
                          )
                        }
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ol>
              {form.goals.length < MAX_GOALS && (
                <button
                  type="button"
                  className="button button--secondary"
                  disabled={busy}
                  onClick={() =>
                    changeGoals(
                      [...form.goals, { text: '' }],
                      form.goals.length,
                    )
                  }
                >
                  Add goal
                </button>
              )}
            </fieldset>
          </section>
          <SourcePanel
            filename={form.sourceFilename.trim() || 'Submission'}
            text={form.sourceText}
          />
        </div>
        {error !== null && !fields.shown && (
          <ErrorAlert error={error} onRetry={() => submit()} />
        )}
        <div className="actions">
          <button type="submit" className="button" disabled={busy}>
            Review question drafts
          </button>
          <p role="status" className="live-status">
            {busy ? step : ''}
          </p>
        </div>
        {discardsQuestions && (
          <p className="meta">
            Saving changes here discards the questions you prepared.
          </p>
        )}
      </form>
    </>
  )
}

function sameSetup(stored: AssessmentInput, input: AssessmentInput): boolean {
  return (
    stored.title === input.title &&
    stored.sourceFilename === input.sourceFilename &&
    stored.sourceText === input.sourceText &&
    stored.goals.length === input.goals.length &&
    stored.goals.every((goal, index) => goal.text === input.goals[index].text)
  )
}
