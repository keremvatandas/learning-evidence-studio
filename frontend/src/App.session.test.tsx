import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  completeInterview,
  draftQuestions,
  getReport,
  getSession,
  saveReview,
  type Answer,
  type SavedReview,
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
import { sessionIn, supervisedSessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
  completeInterview: vi.fn(),
  createAssessment: vi.fn(),
  getReport: vi.fn(),
  saveReview: vi.fn(),
}))

const SESSION_RESET_NOTICE =
  'You signed in or out in another tab, so this page now shows the current session.'

const csrfFailed = () =>
  new ApiError(403, 'csrf_failed', 'Missing or invalid CSRF token.')

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App after the session was reset elsewhere', () => {
  it('reloads the current session when a write is rejected for its CSRF token', async () => {
    sessionIn(makeAssessment({ title: 'Old title' }))
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockRejectedValue(csrfFailed())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await screen.findByRole('heading', { name: 'Review question drafts' })

    // Meanwhile another tab started over and set up a new assessment.
    sessionIn(makeAssessment({ title: 'New title' }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    const notice = await screen.findByText(SESSION_RESET_NOTICE)
    expect(notice).toHaveAttribute('role', 'status')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up an assessment' }),
    ).toBeInTheDocument()
    expect(screen.getByDisplayValue('New title')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(getSession).toHaveBeenCalledTimes(2)
    expect(approveQuestions).toHaveBeenCalledOnce()
  })

  it('does not reload again for a failure from before the reload', async () => {
    const review = makeAssessment({ state: 'review', revision: 3, questions })
    sessionIn(review)
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const rejects: ((error: unknown) => void)[] = []
    vi.mocked(saveReview).mockImplementation(
      () => new Promise<SavedReview>((_, reject) => rejects.push(reject)),
    )
    const user = userEvent.setup()
    render(<App />)
    const card = (name: RegExp) => screen.findByRole('article', { name })
    const save = { name: 'Save decision' }
    const g1 = await card(/^G1/)
    await user.click(within(g1).getByRole('radio', { name: /Sufficient/ }))
    await user.click(within(g1).getByRole('button', save))
    await user.click(within(await card(/^G2/)).getByRole('button', save))
    expect(rejects).toHaveLength(2)

    // Another tab reset the session; the first save fails and the page reloads.
    sessionIn(review)
    await act(async () => rejects[0](csrfFailed()))
    const note = within(await card(/^G1/)).getByRole('textbox', {
      name: 'Teacher note',
    })
    await user.type(note, 'Unsaved note')
    await act(async () => rejects[1](csrfFailed()))

    expect(note).toBeInTheDocument()
    expect(note).toHaveValue('Unsaved note')
    expect(getSession).toHaveBeenCalledTimes(2)
    expect(screen.getByText(SESSION_RESET_NOTICE)).toBeInTheDocument()
  })
})

describe('App header on the student’s screens', () => {
  it('offers Your assessments in the report, not on the hand-back screen', async () => {
    const answered = (questionId: string): Answer => ({
      questionId,
      status: 'answered',
      text: 'Answer',
      answeredAt: '2026-12-04T09:10:00Z',
    })
    supervisedSessionIn(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [Q1, Q2, Q3].map(answered),
      }),
    )
    vi.mocked(completeInterview).mockResolvedValue({
      state: 'review',
      revision: 3,
    })
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )

    // The student still holds the device here.
    const open = await screen.findByRole('button', {
      name: 'Open teacher review',
    })
    expect(
      screen.queryByRole('link', { name: 'Your assessments' }),
    ).not.toBeInTheDocument()

    await user.click(open)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Your assessments' }),
    ).toBeInTheDocument()
  })
})
