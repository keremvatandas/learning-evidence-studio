import { useLayoutEffect, useRef } from 'react'
import { ErrorAlert } from '../../components/ErrorAlert'
import { useAction } from '../../useAction'
import './FinishConfirm.css'

interface Props {
  answered: number
  skipped: number
  onFinish: () => Promise<void>
  onPrevious: () => void
  /** Move focus here when arriving from a question. */
  focusOnMount?: boolean
}

export function FinishConfirm({
  answered,
  skipped,
  onFinish,
  onPrevious,
  focusOnMount = false,
}: Props) {
  const { run, pending: busy, error } = useAction()
  const headingRef = useRef<HTMLHeadingElement>(null)

  // In the commit, as ViewHeading does: never shown without focus.
  useLayoutEffect(() => {
    if (focusOnMount) headingRef.current?.focus()
  }, [focusOnMount])

  function finish() {
    return run(onFinish)
  }

  return (
    <div>
      <section className="card" aria-labelledby="finish-title">
        <h2
          id="finish-title"
          ref={headingRef}
          tabIndex={-1}
          className="card-title"
        >
          Ready to finish?
        </h2>
        <ul className="finish-counts">
          <li>
            <span className="finish-counts__number">{answered}</span> answered
          </li>
          <li>
            <span className="finish-counts__number">{skipped}</span> skipped
          </li>
        </ul>
        <p className="meta">
          After you finish, the answers can no longer be changed and your
          teacher reviews them.
        </p>
      </section>
      {error !== null && <ErrorAlert error={error} onRetry={finish} />}
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={finish}
        >
          Finish interview
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={busy}
          onClick={onPrevious}
        >
          Previous
        </button>
        <p role="status" className="live-status">
          {busy ? 'Finishing…' : ''}
        </p>
      </div>
    </div>
  )
}
