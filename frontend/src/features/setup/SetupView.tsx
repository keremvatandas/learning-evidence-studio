import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ApiError,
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
import { Link } from '../../router'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import { useLeaveWarning } from '../../useLeaveWarning'
import { DraftProgress } from './DraftProgress'
import {
  mergeSetup,
  sameSetup,
  SETUP_FIELDS,
  setupInput,
  type SetupField,
  unsettledFields,
} from './mergeSetup'
import './SetupView.css'

type DraftMode = 'offline' | 'ai'
const MAX_GOALS = 3
const FIELDS = new Set(['title', 'sourceFilename', 'sourceText'])
const FIELD_LABELS: Record<SetupField, string> = {
  title: 'Title',
  sourceFilename: 'File name',
  sourceText: 'Source text',
  goals: 'Learning goals',
}
// Neutral on purpose: after lost creates the saved value may be this form's
// own earlier attempt, not a change made in another tab or window.
const CONFLICT_HEADINGS: Record<SetupField, string> = {
  title: 'A different title is saved.',
  sourceFilename: 'A different file name is saved.',
  sourceText: 'A different source text is saved.',
  goals: 'Different learning goals are saved.',
}
const LIST = new Intl.ListFormat('en', { type: 'conjunction' })

interface Props {
  /**
   * The form's first values: the example package or the stored assessment.
   * Later changes are ignored; a newer `assessment` is merged in instead, so
   * an in-place reload keeps what was typed.
   */
  content: AssessmentInput
  /** The stored assessment, or null when it has not been created yet. */
  assessment: Assessment | null
  /** True when questions prepared for the stored setup would be discarded. */
  discardsQuestions?: boolean
  editedQuestions?: boolean
  /** The assessment as stored by a create or a setup save, right away. */
  onStored: (assessment: Assessment) => void
  /** Drafts for the stored revision of the assessment. */
  onDrafted: (
    drafted: Pick<Assessment, 'id' | 'revision'>,
    drafts: Drafts,
  ) => void
  /**
   * A replayed create found its assessment changed elsewhere: the shell opens
   * it by `id` (the conflict that follows reloads it).
   */
  onCreatedElsewhere?: (id: string) => void
}

export function SetupView({
  content,
  assessment,
  discardsQuestions = false,
  editedQuestions = false,
  onStored,
  onDrafted,
  onCreatedElsewhere,
}: Props) {
  // One id per setup: a retried create reuses it, even with other content,
  // so the server answers a replay with what it stored under that id.
  const [assessmentId] = useState(() => crypto.randomUUID())
  // The setups this form sent to create that may be what was stored: a create
  // whose answer was lost may have stored any of them. Recognises a replay as
  // its own, and holds the possible bases of a merge when the store holds
  // this form's create.
  const [createdFrom, setCreatedFrom] = useState<AssessmentInput[]>([])
  const [initial] = useState(() => setupInput(content))
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [lastMode, setLastMode] = useState<DraftMode>('offline')
  // The stored assessment the form last took in. What a newer one changed
  // since was changed in another tab or window; the form's own saves are
  // recorded in submit, so they never count as such a change.
  const [seen, setSeen] = useState(assessment)
  // Fields changed both here and elsewhere, with the stored value, until the
  // teacher chooses which version to keep.
  const [conflicts, setConflicts] = useState<Partial<AssessmentInput>>({})
  const conflicted = SETUP_FIELDS.filter((field) => field in conflicts)
  // Counts merges that left a choice; each one moves focus to the first
  // notice. A merge can disable the submit button that had focus, and the
  // notice may open off screen.
  const [conflictMerges, setConflictMerges] = useState(0)
  const firstNoticeRef = useRef<HTMLDivElement>(null)
  // Adjusted during render, not in an effect, so no frame shows a form that
  // would save over the newer setup. An older one (a load that raced a save
  // of this form) changes nothing.
  if (
    assessment !== null &&
    (seen === null ||
      assessment.id !== seen.id ||
      assessment.revision > seen.revision)
  ) {
    // Nothing taken in yet: the store started from a setup this form sent if
    // it holds this form's create, else (another tab created it) from
    // `initial`. Where those setups disagree the base is unknown, so a field
    // that differs there is left to the teacher.
    const sent =
      assessment.id === assessmentId && createdFrom.length > 0
        ? createdFrom
        : [initial]
    const merge =
      seen === null
        ? mergeSetup(sent[0], form, assessment, [
            ...conflicted,
            ...unsettledFields(sent),
          ])
        : mergeSetup(seen, form, assessment, conflicted)
    setSeen(assessment)
    setForm(merge.merged)
    // Replaced, not added to: an open choice must offer what is stored now.
    setConflicts(merge.conflicts)
    if (Object.keys(merge.conflicts).length > 0) {
      setConflictMerges((count) => count + 1)
    }
  }

  // In the commit, as ViewHeading does; focusing also scrolls it into view.
  useLayoutEffect(() => {
    if (conflictMerges > 0) firstNoticeRef.current?.focus()
  }, [conflictMerges])
  const { run, pending: busy, error, clearError } = useAction()
  const aiPhase =
    busy && lastMode === 'ai' ? (saving ? 'saving' : 'generating') : undefined
  // A late answer must not move a teacher who has left this form.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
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

  /** Settle a conflict for `field`, then return to its control. */
  function choose(field: SetupField, useSaved: boolean) {
    const saved = conflicts[field]
    if (useSaved) clearError() // an error describes the value just replaced
    flushSync(() => {
      if (useSaved) setForm((current) => ({ ...current, [field]: saved }))
      setConflicts((current) => {
        const rest = { ...current }
        delete rest[field]
        return rest
      })
    })
    const control = field === 'goals' ? 'goals.0.text' : field
    document.getElementById(fields.id(control))?.focus()
  }

  function submit(mode: DraftMode) {
    const input = form
    if (
      mode === 'ai' &&
      editedQuestions &&
      !window.confirm('Replace your question edits with new AI drafts?')
    )
      return
    setLastMode(mode)
    /** The form's own write: taken in as seen, never merged as a change. */
    const stored = (current: Assessment) => {
      // A result that arrives after a newer load was taken in stays older.
      setSeen((last) =>
        last?.id === current.id && last.revision > current.revision
          ? last
          : current,
      )
      onStored(current)
    }
    void run(
      async () => {
        setSaving(true)
        // Each stored result goes to the shell at once: if drafting then
        // fails, a retry starts from it instead of writing again.
        let current = assessment
        if (current === null) {
          // Recorded before the request: its answer may be lost after it is stored.
          const sent = [...createdFrom, input]
          setCreatedFrom(sent)
          const created = await createAssessment(assessmentId, input)
          // A replay answers with the setup as stored now. Unless this form
          // sent it, another tab changed it: the shell reloads it in place,
          // and the form merges it in instead of saving over it.
          if (!sent.some((setup) => sameSetup(setup, created))) {
            // A create is answered with its own input, so this one stored nothing.
            setCreatedFrom(createdFrom)
            if (mounted.current) onCreatedElsewhere?.(created.id)
            throw new ApiError(
              409,
              'stale_revision',
              'The assessment has changed; reload it.',
            )
          }
          current = created
          stored(current)
        }
        // A replayed create returns what is stored now, which may be an
        // earlier attempt of this form rather than this input.
        if (!sameSetup(current, input)) {
          current = await saveSetup(current.id, current.revision, input)
          stored(current)
        }
        setSaving(false)
        const { id, revision } = current
        const drafted =
          mode === 'ai'
            ? await draftQuestions(id, revision, 'ai')
            : await draftQuestions(id, revision)
        onDrafted({ id, revision }, drafted)
      },
      { changesState: assessment === null || !sameSetup(assessment, input) },
    )
  }

  /** The choice offered under a field whose saved value differs from the form's. */
  function conflictNotice(field: SetupField) {
    const saved = conflicts[field]
    if (saved === undefined) return null
    const headingId = fields.id(`${field}-conflict`)
    return (
      <div
        ref={field === conflicted[0] ? firstNoticeRef : undefined}
        role="group"
        aria-labelledby={headingId}
        tabIndex={-1}
        className="setup-conflict"
      >
        <p id={headingId} className="setup-conflict__title">
          {CONFLICT_HEADINGS[field]}
        </p>
        <p className="meta">The saved version:</p>
        <pre
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- lets keyboard users scroll a long text
          tabIndex={0}
          className="setup-conflict__saved"
        >
          {typeof saved === 'string'
            ? saved
            : saved
                .map((goal, index) => `${goalLabel(index + 1)} · ${goal.text}`)
                .join('\n')}
        </pre>
        <div className="setup-conflict__actions">
          <button
            type="button"
            className="button button--secondary"
            disabled={busy}
            onClick={() => choose(field, true)}
          >
            Use the saved version
          </button>
          <button
            type="button"
            className="button button--secondary"
            disabled={busy}
            onClick={() => choose(field, false)}
          >
            Keep mine
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <ViewHeading>Set up an assessment</ViewHeading>
      <p className="view-lead">
        Check the assignment and the goals, review the questions, hand the
        device to the student, then decide on each goal from the answers.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit('offline')
        }}
        noValidate
      >
        <div className="draft-controls">
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy || conflicted.length > 0}
              aria-describedby={`${fields.id('ai-note')} ${fields.id('status')}`}
              onClick={() => submit('ai')}
            >
              Generate with AI
            </button>
            <button
              type="submit"
              className="button button--secondary"
              disabled={busy || conflicted.length > 0}
              aria-describedby={fields.id('status')}
            >
              Review question drafts
            </button>
            <Link to="/teacher/settings">AI settings</Link>
          </div>
          <p id={fields.id('ai-note')} className="meta">
            AI generation sends the submission text and learning goals to the
            configured provider.
          </p>
          <DraftProgress id={fields.id('status')} phase={aiPhase}>
            {busy
              ? saving
                ? 'Saving the setup…'
                : 'Preparing question drafts…'
              : conflicted.length > 0
                ? `Choose which version to keep: ${LIST.format(conflicted.map((field) => FIELD_LABELS[field]))}.`
                : ''}
          </DraftProgress>
          {error !== null && !fields.shown && (
            <ErrorAlert
              error={error}
              // Retrying would save over a version the teacher has not chosen.
              retryDisabled={conflicted.length > 0}
              onRetry={() => submit(lastMode)}
            />
          )}
          {discardsQuestions && (
            <p className="meta">
              Saving changes here discards the questions you prepared.
            </p>
          )}
        </div>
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
              {conflictNotice('title')}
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
              {conflictNotice('sourceFilename')}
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
              {conflictNotice('sourceText')}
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
              {conflictNotice('goals')}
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
      </form>
    </>
  )
}
