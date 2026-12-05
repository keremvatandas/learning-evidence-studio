import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, approveQuestions } from '../../api'
import { drafts, makeAssessment, questions } from '../../test/fixtures'
import { QuestionReview } from './QuestionReview'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  approveQuestions: vi.fn(),
}))

const assessment = makeAssessment({ revision: 2 })

beforeEach(() => {
  vi.resetAllMocks()
})

describe('QuestionReview', () => {
  it('lists each draft with its factor, goal and source lines', () => {
    render(
      <QuestionReview
        assessment={assessment}
        drafts={drafts}
        onApproved={vi.fn()}
      />,
    )

    const list = screen.getByRole('list', { name: 'Question drafts' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent(
      'Q1Why does a missing reservation return 404?Knowledge · G1 · Source lines 3–4',
    )
    expect(items[2]).toHaveTextContent('Self-evaluation · G2 · Source line 2')
  })

  it('counts the questions per learning goal', () => {
    render(
      <QuestionReview
        assessment={assessment}
        drafts={drafts}
        onApproved={vi.fn()}
      />,
    )

    const coverage = screen.getByRole('list', { name: 'Goal coverage' })
    expect(
      within(coverage)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'G1Explain how a missing reservation is handled.1 question',
      'G2Handle a temporary store failure.2 questions',
    ])
  })

  it('approves the drafts at the current revision', async () => {
    const started = { state: 'interview' as const, revision: 3, questions }
    vi.mocked(approveQuestions).mockResolvedValue(started)
    const onApproved = vi.fn()
    const user = userEvent.setup()
    render(
      <QuestionReview
        assessment={assessment}
        drafts={drafts}
        onApproved={onApproved}
      />,
    )

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    expect(approveQuestions).toHaveBeenCalledWith(assessment.id, 2, drafts)
    expect(onApproved).toHaveBeenCalledWith(started)
  })

  it('shows a failed approval and approves on retry', async () => {
    const started = { state: 'interview' as const, revision: 3, questions }
    vi.mocked(approveQuestions)
      .mockRejectedValueOnce(
        new ApiError(0, 'network_error', 'Cannot reach the server.'),
      )
      .mockResolvedValueOnce(started)
    const onApproved = vi.fn()
    const user = userEvent.setup()
    render(
      <QuestionReview
        assessment={assessment}
        drafts={drafts}
        onApproved={onApproved}
      />,
    )

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    expect(onApproved).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(onApproved).toHaveBeenCalledWith(started)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('explains when no drafts are available', () => {
    render(
      <QuestionReview
        assessment={assessment}
        drafts={[]}
        onApproved={vi.fn()}
      />,
    )

    expect(screen.getByText(/No question drafts/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Approve and start interview' }),
    ).not.toBeInTheDocument()
  })
})
