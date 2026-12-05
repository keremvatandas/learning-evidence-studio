import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { ErrorAlert } from './ErrorAlert'

describe('ErrorAlert', () => {
  it('announces the server message and offers a retry', async () => {
    const onRetry = vi.fn()
    render(
      <ErrorAlert
        error={new ApiError(409, 'stale_revision', 'Reload it.')}
        onRetry={onRetry}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Reload it.')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('falls back to a generic message for unknown errors', () => {
    render(<ErrorAlert error={new Error('boom')} />)

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
