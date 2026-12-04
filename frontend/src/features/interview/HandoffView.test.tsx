import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HandoffView } from './HandoffView'

describe('HandoffView', () => {
  it('shows one message and one action that continues', async () => {
    const onContinue = vi.fn()
    render(
      <HandoffView
        heading="Hand the device to the student"
        action="Start interview"
        onContinue={onContinue}
      >
        The questions are ready.
      </HandoffView>,
    )

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Hand the device to the student',
      }),
    ).toHaveFocus()
    expect(screen.getByText('The questions are ready.')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(1)

    await userEvent.click(
      screen.getByRole('button', { name: 'Start interview' }),
    )
    expect(onContinue).toHaveBeenCalledOnce()
  })
})
