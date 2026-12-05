import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { FinishConfirm } from './FinishConfirm'

function renderConfirm(onFinish: () => Promise<void>) {
  const onPrevious = vi.fn()
  render(
    <FinishConfirm
      answered={2}
      skipped={1}
      onFinish={onFinish}
      onPrevious={onPrevious}
    />,
  )
  return { onPrevious, user: userEvent.setup() }
}

describe('FinishConfirm', () => {
  it('shows how many questions were answered and skipped', () => {
    renderConfirm(vi.fn())

    expect(screen.getByText('answered')).toHaveTextContent('2 answered')
    expect(screen.getByText('skipped')).toHaveTextContent('1 skipped')
  })

  it('disables finishing while it runs', async () => {
    const { user } = renderConfirm(() => new Promise(() => {}))

    await user.click(screen.getByRole('button', { name: 'Finish interview' }))

    expect(
      screen.getByRole('button', { name: 'Finish interview' }),
    ).toBeDisabled()
  })

  it('reports a failure and finishes on retry', async () => {
    const onFinish = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce()
    const { user } = renderConfirm(onFinish)

    await user.click(screen.getByRole('button', { name: 'Finish interview' }))
    await user.click(await screen.findByRole('button', { name: 'Try again' }))

    expect(onFinish).toHaveBeenCalledTimes(2)
  })

  it('goes back to the last question', async () => {
    const { user, onPrevious } = renderConfirm(vi.fn())

    await user.click(screen.getByRole('button', { name: 'Previous' }))

    expect(onPrevious).toHaveBeenCalledOnce()
  })
})
