import { useContext, useEffect, useState } from 'react'
import { getReport, type Report, type SavedReview } from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { SourcePanel } from '../../components/SourcePanel'
import { ViewHeading } from '../../components/ViewHeading'
import { goalLabel } from '../../labels'
import { ActionHostContext } from '../../useAction'
import { DecisionChip } from './DecisionChip'
import { GoalCard, SOURCE_PANEL_ID, type Lines } from './GoalCard'
import './ReportView.css'

export function ReportView({ assessmentId }: { assessmentId: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  // The lines of the evidence item the teacher last followed to the source.
  const [shownLines, setShownLines] = useState<Lines>()
  // A decision still saving would print as its previous value.
  const { writing } = useContext(ActionHostContext)

  useEffect(() => {
    let active = true
    getReport(assessmentId).then(
      (loaded) => {
        if (active) setReport(loaded)
      },
      (caught: unknown) => {
        if (active) setError(caught)
      },
    )
    return () => {
      active = false
    }
  }, [assessmentId, attempt])

  function retry() {
    setError(null)
    setAttempt((current) => current + 1)
  }

  function reviewSaved({ goalId, ...review }: SavedReview) {
    setReport(
      (current) =>
        current && {
          ...current,
          goals: current.goals.map((goal) =>
            goal.id === goalId ? { ...goal, review } : goal,
          ),
        },
    )
  }

  return (
    <>
      <ViewHeading>Evidence report</ViewHeading>
      <p role="status" className="live-status">
        {report === null && error === null ? 'Loading the report…' : ''}
      </p>
      {error !== null && <ErrorAlert error={error} onRetry={retry} />}
      {report && (
        <>
          <div className="report-toolbar">
            <div>
              <p className="view-lead">
                {report.assessment.title} / Teacher review
              </p>
              <p className="meta report-guide">
                For each goal, choose a decision and tick the answers it rests
                on.
              </p>
            </div>
            <button
              type="button"
              className="button button--secondary"
              disabled={writing}
              onClick={() => window.print()}
            >
              Print report / PDF
            </button>
          </div>
          <div className="two-column report-columns">
            <div className="report-goals">
              {report.goals.map((goal) => (
                <GoalCard
                  key={goal.id}
                  assessmentId={assessmentId}
                  sourceFilename={report.assessment.sourceFilename}
                  goal={goal}
                  onReviewSaved={reviewSaved}
                  onShowLines={setShownLines}
                />
              ))}
            </div>
            <aside className="report-aside" aria-label="Summary">
              <section className="card" aria-labelledby="decisions-title">
                <h2 id="decisions-title" className="card-title">
                  Teacher decisions
                </h2>
                <ul
                  className="decision-summary"
                  aria-labelledby="decisions-title"
                >
                  {report.goals.map((goal) => (
                    <li key={goal.id}>
                      <p className="decision-summary__goal">
                        <span className="goal-badge">
                          {goalLabel(goal.position)}
                        </span>{' '}
                        {goal.text}
                      </p>
                      <DecisionChip decision={goal.review.decision} />
                    </li>
                  ))}
                </ul>
              </section>
              <SourcePanel
                id={SOURCE_PANEL_ID}
                filename={report.assessment.sourceFilename}
                text={report.assessment.sourceText}
                highlight={shownLines}
              />
            </aside>
          </div>
          <p className="report-citation">
            Assessment factors follow the P-MFA model (
            <a href="https://aclanthology.org/2025.iwclul-1.1/">
              Hämäläinen &amp; Leiviskä, 2025
            </a>
            ).
          </p>
        </>
      )}
    </>
  )
}
