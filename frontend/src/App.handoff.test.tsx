import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  completeInterview,
  draftQuestions,
  getReport,
  type Answer,
} from './api'
import {
  drafts,
  makeAssessment,
  makeReport,
  Q1,
  Q2,
  Q3,
  questions,
} from './test/fixtures'
import { sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
  completeInterview: vi.fn(),
  getReport: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'

const invalidState = () =>
  new ApiError(409, 'invalid_state', 'The assessment is not in that state.')

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App when an in-place reload lands in the other role’s state', () => {
  it('asks the student to hand the device back before showing the report', async () => {
    const answered = (questionId: string): Answer => ({
      questionId,
      status: 'answered',
      text: 'Answer',
      answeredAt: '2026-12-04T09:10:00Z',
    })
    sessionIn(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [Q1, Q2, Q3].map(answered),
      }),
    )
    vi.mocked(getReport).mockResolvedValue(makeReport())
    // The completion is stored but its answer is lost; the retry conflicts.
    vi.mocked(completeInterview)
      .mockRejectedValueOnce(
        new ApiError(0, 'network_error', 'Cannot reach the server.'),
      )
      .mockRejectedValueOnce(invalidState())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )
    await screen.findByRole('alert')

    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device back to your teacher',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Evidence report' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Save decision' }),
    ).not.toBeInTheDocument()
    expect(getReport).not.toHaveBeenCalled()
    // The student still holds the device: deleting everything is not offered.
    expect(
      screen.queryByRole('button', { name: 'Start over' }),
    ).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Open teacher review' }),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
  })

  it('asks the teacher to hand the device over before showing a question', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockRejectedValue(invalidState())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Review question drafts',
    })

    // Meanwhile another tab approved the questions.
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device to the student',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('textbox', { name: 'Your answer' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(drafts[0].prompt)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Start interview' }))
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Assessment interview',
      }),
    ).toHaveFocus()
    expect(screen.getByText(drafts[0].prompt)).toBeInTheDocument()
  })
})
