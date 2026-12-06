import { useState } from 'react'
import {
  createStudentCode,
  startSupervisedInterview,
  type Assessment,
} from '../../api'
import { ErrorAlert } from '../../components/ErrorAlert'
import { ViewHeading } from '../../components/ViewHeading'
import { useAction } from '../../useAction'

export function StudentAccess({
  id,
  hasAnswers,
  onRefresh,
  onSupervisedInterview,
}: {
  id: string
  hasAnswers: boolean
  onRefresh: () => void
  onSupervisedInterview: (assessment: Assessment) => void
}) {
  const [code, setCode] = useState('')
  const { run, pending, error } = useAction()

  function issue() {
    void run(async () => setCode((await createStudentCode(id)).code))
  }

  function startSupervised() {
    setCode('')
    void run(async () =>
      onSupervisedInterview(await startSupervisedInterview(id)),
    )
  }

  return (
    <>
      <ViewHeading>Student sign-in</ViewHeading>
      <div className="card">
        <p className="meta">
          {hasAnswers
            ? 'This interview already has answers. The current student can continue in their signed-in browser. Start a new interview for another student.'
            : 'Give the student a one-time code to enter on the sign-in page. Codes expire in one hour. Creating a new code replaces previous student access.'}
        </p>
        {code && !hasAnswers && (
          <p role="status">
            Sign-in code{' '}
            <strong>
              <code>{code}</code>
            </strong>
          </p>
        )}
        {error !== null && <ErrorAlert error={error} />}
        <div className="actions">
          {!hasAnswers && (
            <button
              type="button"
              className="button"
              onClick={issue}
              disabled={pending}
            >
              {code ? 'Create new sign-in code' : 'Create student sign-in code'}
            </button>
          )}
          <button
            type="button"
            className="button button--secondary"
            onClick={onRefresh}
            disabled={pending}
          >
            Refresh assessment
          </button>
        </div>
      </div>
      <p className="meta">
        Continuing on this device ends separate student access and keeps saved
        answers.
      </p>
      <div className="actions">
        <button
          type="button"
          className="button button--secondary"
          onClick={startSupervised}
          disabled={pending}
        >
          {hasAnswers
            ? 'Continue with the same student on this device'
            : 'Start interview on this device'}
        </button>
      </div>
    </>
  )
}
