import { ApiError } from '../api'
import './ErrorAlert.css'

interface Props {
  error: unknown
  onRetry?: () => void
  retryDisabled?: boolean
}

/** An announced error message with an optional "Try again" action. */
export function ErrorAlert({ error, onRetry, retryDisabled }: Props) {
  return (
    <div role="alert" className="error-alert">
      <p>{describeError(error)}</p>
      {onRetry && (
        <button
          type="button"
          className="button"
          disabled={retryDisabled}
          onClick={onRetry}
        >
          Try again
        </button>
      )}
    </div>
  )
}

export function describeError(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Something went wrong. Please try again.'
}
