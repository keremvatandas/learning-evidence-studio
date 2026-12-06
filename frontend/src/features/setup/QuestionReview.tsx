import { useId, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  approveQuestions,
  draftQuestions,
  type Assessment,
  type DraftQuestion,
  type Drafts,
  type Goal,
  type InterviewStarted,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { lineCount, SourcePanel } from '../../components/SourcePanel'
import { ViewHeading } from '../../components/ViewHeading'
import {
  FACTOR_LABELS,
  goalLabel,
  pluralize,
  questionLabel,
} from '../../labels'
import { Link } from '../../router'
import { useAction } from '../../useAction'
import { useFieldErrors } from '../../useFieldErrors'
import { DraftProgress } from './DraftProgress'
import { QuestionCard } from './QuestionCard'
import './QuestionReview.css'

/** The server approves 3 to 5 questions (`rules.validate_question_set`). */
const MIN_QUESTIONS = 3
const MAX_QUESTIONS = 5
const REQUIRED_FACTORS = [
  'knowledge',
  'application',
  'self_evaluation',
] as const
const QUESTION_FIELD =
  /^questions\.(\d+)\.(goalId|factor|difficulty|prompt|lineStart|lineEnd)$/
const LIST = new Intl.ListFormat('en', { type: 'conjunction' })
const DRAFT_COPY: Record<Drafts['mode'], { label: string; lead: string }> = {
  offline: {
    label: 'Offline question set',
    lead: 'Edit, add or remove questions. A goal you added or changed has no ready-made question, so write one for it. Check each question’s learning goal and source lines before the student sees it.',
  },
  manual: {
    label: 'Own questions needed',
    lead: 'No ready-made question fits, so this assignment needs its own questions. Write three to five that cover every learning goal.',
  },
  ai: {
    label: 'AI-generated question set',
    lead: 'Check the learning goal, factor, source lines and suggested difficulty for each draft before approving.',
  },
}

interface Props {
  assessment: Assessment
  mode: Drafts['mode']
  aiAvailable?: boolean
  edited?: boolean
  questions: DraftQuestion[]
  onGenerated: (generated: Drafts) => void
  onChange: (questions: DraftQuestion[]) => void
  onApproved: (started: InterviewStarted) => void
  /** Return to the setup form; the questions are kept for this revision. */
  onBack: () => void
}

export function QuestionReview({
  assessment,
  mode,
  aiAvailable,
  edited,
  questions,
  onGenerated,
  onChange,
  onApproved,
  onBack,
}: Props) {
  const ids = useId()
  const { run, pending: approving, error, clearError } = useAction()
  const generation = useAction()
  const busy = approving || generation.pending
  const fields = useFieldErrors(
    error,
    (field) =>
      field === 'questions' ||
      Number(QUESTION_FIELD.exec(field)?.[1]) < questions.length,
  )
  // The card last focused, whose lines the source panel highlights.
  const [focused, setFocused] = useState<number | null>(null)
  const lastLine = lineCount(assessment.sourceText)
  const blockers = approvalBlockers(questions, assessment.goals, lastLine)
  const statusId = `${ids}-status`
  const nextId = `${ids}-next`
  const aiNoteId = `${ids}-ai-note`

  function approve() {
    return run(async () =>
      onApproved(
        await approveQuestions(assessment.id, assessment.revision, questions),
      ),
    )
  }

  function generate() {
    if (
      edited &&
      !window.confirm('Replace your question edits with new AI drafts?')
    )
      return
    clearError()
    return generation.run(
      async () => {
        const generated = await draftQuestions(
          assessment.id,
          assessment.revision,
          'ai',
        )
        setFocused(null)
        onGenerated(generated)
      },
      { changesState: false },
    )
  }

  /** Change the set, then focus the element with id `focusId`. */
  function changeSet(next: DraftQuestion[], focusId: string) {
    clearError() // a question error names a position that may have moved
    generation.clearError()
    flushSync(() => onChange(next))
    document.getElementById(focusId)?.focus()
  }

  function add() {
    const uncovered = assessment.goals.find(
      (goal) => !questions.some((q) => q.goalId === goal.id),
    )
    const added: DraftQuestion = {
      goalId: (uncovered ?? assessment.goals[0]).id,
      factor: 'knowledge',
      prompt: '',
      lineStart: 1,
      lineEnd: 1,
    }
    changeSet(
      [...questions, added],
      fields.id(`questions.${questions.length}.prompt`),
    )
  }

  function remove(index: number) {
    const rest = questions.filter((_, i) => i !== index)
    changeSet(
      rest,
      rest.length === 0
        ? fields.id('add')
        : fields.id(`questions.${Math.min(index, rest.length - 1)}.prompt`),
    )
  }

  const shownQuestion = focused === null ? undefined : questions[focused]
  const highlight =
    shownQuestion && validRange(shownQuestion, lastLine)
      ? { start: shownQuestion.lineStart, end: shownQuestion.lineEnd }
      : undefined

  return (
    <>
      <ViewHeading>Review question drafts</ViewHeading>
      <p className="view-lead">{DRAFT_COPY[mode].lead}</p>
      <div className="draft-controls">
        <div className="actions">
          <button
            type="button"
            className="button button--secondary"
            aria-describedby={aiNoteId}
            disabled={busy || !aiAvailable}
            onClick={generate}
          >
            Generate with AI
          </button>
        </div>
        <p id={aiNoteId} className="meta">
          {aiAvailable ? (
            'Sends the submission text and learning goals to the configured AI provider. Generated questions replace the current drafts.'
          ) : (
            <>
              Connect a provider in{' '}
              <Link to="/teacher/settings">AI settings</Link>.
            </>
          )}
        </p>
        <DraftProgress phase={generation.pending ? 'generating' : undefined}>
          {mode === 'ai' && generation.error === null && (
            <span className="visually-hidden">
              AI drafts are ready to review.
            </span>
          )}
        </DraftProgress>
        {generation.error !== null && (
          <ErrorAlert
            error={generation.error}
            onRetry={generate}
            retryDisabled={busy}
          />
        )}
      </div>
      <div className="two-column">
        <section className="card" aria-labelledby={`${ids}-title`}>
          <p className="eyebrow">{DRAFT_COPY[mode].label}</p>
          <h2 id={`${ids}-title`} className="card-title">
            Questions for this interview
          </h2>
          {questions.length === 0 ? (
            <p className="meta">No questions yet.</p>
          ) : (
            <ol className="question-list" aria-label="Question drafts">
              {questions.map((question, index) => (
                <QuestionCard
                  key={index}
                  index={index}
                  question={question}
                  goals={assessment.goals}
                  lastLine={lastLine}
                  locked={busy}
                  fields={fields}
                  onChange={(changed) =>
                    onChange(
                      questions.map((q, i) => (i === index ? changed : q)),
                    )
                  }
                  onRemove={() => remove(index)}
                  onFocus={() => setFocused(index)}
                />
              ))}
            </ol>
          )}
          {questions.length < MAX_QUESTIONS && (
            <button
              type="button"
              id={fields.id('add')}
              className="button button--secondary"
              disabled={busy}
              onClick={add}
            >
              Add question
            </button>
          )}
          <p id={statusId} role="status" className="approval-status">
            {blockers.join(' ') || 'Ready to approve.'}
          </p>
          {fields.errorBelow('questions')}
        </section>
        <div className="review-aside">
          <SourcePanel
            filename={assessment.sourceFilename}
            text={assessment.sourceText}
            highlight={highlight}
          />
          <aside className="card" aria-labelledby={`${ids}-coverage`}>
            <h2 id={`${ids}-coverage`} className="card-title">
              Goal coverage
            </h2>
            <ul className="coverage-list" aria-labelledby={`${ids}-coverage`}>
              {assessment.goals.map((goal) => (
                <li key={goal.id} className="coverage-list__item">
                  <span className="goal-badge">{goalLabel(goal.position)}</span>
                  <div>
                    <p className="coverage-list__goal">{goal.text}</p>
                    <GoalFactors
                      questions={questions.filter((q) => q.goalId === goal.id)}
                    />
                  </div>
                </li>
              ))}
            </ul>
            <p className="meta coverage-note">
              The student sees only the questions you approve.
            </p>
          </aside>
        </div>
      </div>
      {error !== null && !fields.shown && (
        <ErrorAlert error={error} onRetry={approve} />
      )}
      <p id={nextId} className="meta">
        Approving locks the questions and the assignment. Then hand the device
        to the student.
      </p>
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy || blockers.length > 0}
          // What blocks approval, or once nothing does, what approving does.
          aria-describedby={[
            statusId,
            fields.errorId('questions'),
            blockers.length === 0 && nextId,
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={approve}
        >
          Approve and start interview
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={busy}
          onClick={onBack}
        >
          Back to setup
        </button>
        <p role="status" className="live-status">
          {approving ? 'Starting the interview…' : ''}
        </p>
      </div>
    </>
  )
}

function GoalFactors({ questions }: { questions: DraftQuestion[] }) {
  if (questions.length === 0) {
    return <p className="coverage-list__missing">No question yet</p>
  }
  const factors = new Set(questions.map((q) => FACTOR_LABELS[q.factor]))
  return (
    <p className="meta">
      {pluralize(questions.length, 'question')} · {[...factors].join(', ')}
    </p>
  )
}

/** True when the question cites whole lines `1 ≤ start ≤ end ≤ lastLine`. */
function validRange({ lineStart, lineEnd }: DraftQuestion, lastLine: number) {
  return (
    Number.isInteger(lineStart) &&
    Number.isInteger(lineEnd) && // an emptied field is NaN
    lineStart >= 1 &&
    lineStart <= lineEnd &&
    lineEnd <= lastLine
  )
}

/** "Q1 needs" or "Q1 and Q3 need", for the questions at `indexes`. */
function questionsThat(indexes: number[], one: string, many: string) {
  const labels = indexes.map((index) => questionLabel(index + 1))
  return `${LIST.format(labels)} ${labels.length === 1 ? one : many}`
}

/** What stops the server from accepting the set, in plain words. */
function approvalBlockers(
  questions: DraftQuestion[],
  goals: Goal[],
  lastLine: number,
) {
  const blockers: string[] = []
  const count = questions.length
  if (count < MIN_QUESTIONS) {
    blockers.push(`Add ${pluralize(MIN_QUESTIONS - count, 'more question')}.`)
  }
  if (count > MAX_QUESTIONS) {
    blockers.push(
      `Remove ${pluralize(count - MAX_QUESTIONS, 'question')} (${MAX_QUESTIONS} at most).`,
    )
  }
  const uncovered = goals
    .filter((goal) => !questions.some((q) => q.goalId === goal.id))
    .map((goal) => goalLabel(goal.position))
  if (uncovered.length > 0) {
    const verb = uncovered.length === 1 ? 'has' : 'have'
    blockers.push(`${LIST.format(uncovered)} ${verb} no question yet.`)
  }
  const indexesWhere = (fails: (q: DraftQuestion) => boolean) =>
    questions.flatMap((q, index) => (fails(q) ? [index] : []))
  // The same idea as the server's not-blank check on the prompt, though the
  // two trim slightly different characters; the server stays the authority.
  const blank = indexesWhere((q) => q.prompt.trim() === '')
  if (blank.length > 0) {
    blockers.push(`${questionsThat(blank, 'needs', 'need')} question text.`)
  }
  const outOfRange = indexesWhere((q) => !validRange(q, lastLine))
  if (outOfRange.length > 0) {
    blockers.push(
      `${questionsThat(outOfRange, 'needs', 'need')} source lines from 1 to ${lastLine}, with the first not after the last.`,
    )
  }
  const factors = new Set(questions.map((question) => question.factor))
  const missing = REQUIRED_FACTORS.filter((factor) => !factors.has(factor))
  if (missing.length > 0 && blockers.length === 0) {
    blockers.push(
      `Add questions for: ${LIST.format(missing.map((factor) => FACTOR_LABELS[factor]))}.`,
    )
  }
  return blockers
}
