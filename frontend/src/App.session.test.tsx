import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  draftQuestions,
  endSession,
  getSession,
} from './api'
import { drafts, example, makeAssessment } from './test/fixtures'
import { freshSession, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
}))

const SESSION_RESET_NOTICE =
  'This session was reset elsewhere, so this page now shows the current one.'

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
    expect(screen.getByText('New title')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(getSession).toHaveBeenCalledTimes(2)
    expect(approveQuestions).toHaveBeenCalledOnce()
  })

  it('reloads instead of deleting again when Start over is rejected for its CSRF token', async () => {
    sessionIn(makeAssessment({ title: 'Stored title' }))
    vi.mocked(endSession).mockRejectedValue(csrfFailed())
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('Stored title')

    // Another tab already started over.
    freshSession()
    await user.click(screen.getByRole('button', { name: 'Start over' }))

    expect(await screen.findByText(SESSION_RESET_NOTICE)).toBeInTheDocument()
    expect(screen.getByText(example.title)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(endSession).toHaveBeenCalledOnce()
  })
})
