import { useState } from 'react'
import {
  completeInterview,
  saveAnswer,
  type Answer,
  type Assessment,
  type Completion,
} from '../../api'
import { SourcePanel } from '../../components/SourcePanel'
import { ViewHeading } from '../../components/ViewHeading'
import { useLeaveWarning } from '../../useLeaveWarning'
import { FinishConfirm } from './FinishConfirm'
import { QuestionStep } from './QuestionStep'
import './InterviewView.css'

interface Props {
  assessment: Assessment
  onCompleted: (completion: Completion) => void
  persistAnswer?: typeof saveAnswer
  submitInterview?: typeof completeInterview
}

/** One question at a time, then a confirmation; index N is the confirmation. */
export function InterviewView({
  assessment,
  onCompleted,
  persistAnswer = saveAnswer,
  submitInterview = completeInterview,
}: Props) {
  const { questions } = assessment
  // A local copy of what the server has stored, updated after each save.
  const [answers, setAnswers] = useState(
    () => new Map(assessment.answers.map((saved) => [saved.questionId, saved])),
  )
  const [index, setIndex] = useState(() => {
    const unanswered = questions.findIndex((q) => !answers.has(q.id))
    return unanswered === -1 ? questions.length : unanswered
  })
  // Unsaved text per question; it outlives navigation and goes once saved.
  const [drafts, setDrafts] = useState(() => new Map<string, string>())
  // Focus follows navigation, but not the first render (the h1 has it then).
  const [navigated, setNavigated] = useState(false)

  function goTo(next: number) {
    setIndex(next)
    setNavigated(true)
  }

  function saved(answer: Answer) {
    setAnswers((current) => new Map(current).set(answer.questionId, answer))
    setDrafts((current) => {
      const next = new Map(current)
      next.delete(answer.questionId)
      return next
    })
    goTo(index + 1)
  }

  async function finish() {
    onCompleted(await submitInterview(assessment.id, assessment.revision))
  }

  const question = questions[index]
  const goal =
    question && assessment.goals.find((g) => g.id === question.goalId)
  const answered = questions.filter(
    (q) => answers.get(q.id)?.status === 'answered',
  ).length
  // Typed text that differs from the saved answer is lost if the page is left.
  useLeaveWarning(
    [...drafts].some(([id, text]) => text !== (answers.get(id)?.text ?? '')),
  )

  return (
    <>
      <ViewHeading>Assessment interview</ViewHeading>
      <p className="view-lead">
        {assessment.title} /{' '}
        {question
          ? `Question ${index + 1} of ${questions.length}`
          : 'Finish the interview'}
      </p>
      <div className="two-column">
        {question && goal ? (
          <QuestionStep
            key={question.id}
            assessmentId={assessment.id}
            persistAnswer={persistAnswer}
            question={question}
            goal={goal}
            text={
              drafts.get(question.id) ?? answers.get(question.id)?.text ?? ''
            }
            onTextChange={(text) =>
              setDrafts((current) => new Map(current).set(question.id, text))
            }
            focusOnMount={navigated}
            onSaved={saved}
            onPrevious={index > 0 ? () => goTo(index - 1) : undefined}
          />
        ) : (
          <FinishConfirm
            answered={answered}
            skipped={questions.length - answered}
            focusOnMount={navigated}
            onFinish={finish}
            onPrevious={() => goTo(questions.length - 1)}
          />
        )}
        <div className="interview-source">
          <SourcePanel
            filename={assessment.sourceFilename}
            text={assessment.sourceText}
            highlight={
              question && { start: question.lineStart, end: question.lineEnd }
            }
          />
          <p className="interview-hint">Read the code before answering.</p>
        </div>
      </div>
    </>
  )
}
