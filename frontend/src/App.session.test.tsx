import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  completeInterview,
  createAssessment,
  draftQuestions,
  endSession,
  getExample,
  getReport,
  getSession,
  saveReview,
  type Answer,
  type SavedReview,
  type Session,
} from './api'
import {
  drafts,
  example,
  makeAssessment,
  makeReport,
  Q1,
  Q2,
  Q3,
  questions,
} from './test/fixtures'
import { freshSession, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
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
    expect(screen.getByDisplayValue('New title')).toBeInTheDocument()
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
    await screen.findByDisplayValue('Stored title')

    // Another tab already started over.
    freshSession()
    await user.click(screen.getByRole('button', { name: 'Start over' }))

    expect(await screen.findByText(SESSION_RESET_NOTICE)).toBeInTheDocument()
    expect(screen.getByDisplayValue(example.title)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(endSession).toHaveBeenCalledOnce()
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

describe('App when Start over fails', () => {
  const busy = () => new ApiError(503, 'busy', 'The database is busy.')

  it('waits for the decision save before allowing a failed reset to be retried', async () => {
    sessionIn(makeAssessment({ state: 'review', revision: 3 }))
    const report = makeReport()
    vi.mocked(getReport).mockResolvedValue(report)
    vi.mocked(endSession).mockRejectedValue(busy())
    let finishSave!: (saved: SavedReview) => void
    vi.mocked(saveReview).mockImplementation(
      () => new Promise((resolve) => (finishSave = resolve)),
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    const goal = await screen.findByRole('article', { name: /^G2/ })
    const reset = screen.getByRole('button', { name: 'Start over' })
    await user.click(reset)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    await user.click(
      within(goal).getByRole('button', { name: 'Save decision' }),
    )

    expect(reset).toBeDisabled()
    expect(retry).toBeDisabled()
    await user.click(retry)
    expect(confirm).toHaveBeenCalledOnce()
    expect(endSession).toHaveBeenCalledOnce()
    const savedGoal = report.goals[1]
    await act(async () =>
      finishSave({ goalId: savedGoal.id, ...savedGoal.review }),
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(endSession).toHaveBeenCalledTimes(2)
  })

  it('asks again before retrying the delete', async () => {
    freshSession()
    vi.mocked(endSession).mockRejectedValueOnce(busy()).mockResolvedValue()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Start over' }))
    const retry = await screen.findByRole('button', { name: 'Try again' })

    confirm.mockReturnValue(false)
    await user.click(retry)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(endSession).toHaveBeenCalledOnce()

    confirm.mockReturnValue(true)
    await user.click(retry)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(endSession).toHaveBeenCalledTimes(2)
  })

  it('drops the failed reset once the teacher carries on', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockResolvedValue({
      state: 'interview',
      revision: 2,
      questions,
    })
    vi.mocked(endSession).mockRejectedValue(busy())
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Start over' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Start interview' }),
    )

    expect(
      await screen.findByRole('heading', { name: 'Assessment interview' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Try again' }),
    ).not.toBeInTheDocument()
  })

  it('does not show a failure that arrives after the teacher moved on', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockResolvedValue({
      state: 'interview',
      revision: 2,
      questions,
    })
    let failDelete: (error: unknown) => void = () => {}
    vi.mocked(endSession).mockReturnValue(
      new Promise((_, reject) => (failDelete = reject)),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Start over' }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Start interview' }),
    )
    await screen.findByRole('heading', { name: 'Assessment interview' })

    await act(async () => failDelete(busy()))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Try again' }),
    ).not.toBeInTheDocument()
  })

  /**
   * Start over is pending when a conflicting approve reloads in place (held);
   * the DELETE then fails, after the screen it was started on was left.
   */
  async function failResetDuringReload(load: Promise<Session>) {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockRejectedValue(
      new ApiError(409, 'stale_revision', 'The assessment has changed.'),
    )
    let failDelete: (error: unknown) => void = () => {}
    vi.mocked(endSession).mockReturnValue(
      new Promise((_, reject) => (failDelete = reject)),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await screen.findByRole('heading', { name: 'Review question drafts' })
    vi.mocked(getSession).mockReturnValue(load)
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )
    await act(async () => failDelete(busy()))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }

  it('does not carry a failed reset onto a screen a reload brings up', async () => {
    // Another tab approved the questions.
    const interview = makeAssessment({
      state: 'interview',
      revision: 2,
      questions,
    })
    let finishLoad: () => void = () => {}
    await failResetDuringReload(
      new Promise((resolve) => {
        finishLoad = () => {
          sessionIn(interview)
          resolve({ csrfToken: 't', assessment: { ...interview } })
        }
      }),
    )

    await act(async () => finishLoad())

    expect(
      await screen.findByRole('heading', { name: 'Assessment interview' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Try again' }),
    ).not.toBeInTheDocument()
  })

  it('offers to retry the reload, not the reset, once the reload fails', async () => {
    let failLoad: (error: unknown) => void = () => {}
    await failResetDuringReload(new Promise((_, reject) => (failLoad = reject)))

    await act(async () =>
      failLoad(new ApiError(0, 'network_error', 'Cannot reach the server.')),
    )

    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Review question drafts' }),
    ).toBeInTheDocument()
    // The failed load may have fetched another session's token.
    expect(screen.getByRole('button', { name: 'Start over' })).toBeDisabled()
    sessionIn(makeAssessment())
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    expect(endSession).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
  })

  it('does not bring back a failed reset when an older load settles', async () => {
    freshSession()
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(
        new ApiError(409, 'assessment_exists', 'Already exists.'),
      )
      .mockResolvedValueOnce(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    let failDelete: (error: unknown) => void = () => {}
    vi.mocked(endSession).mockReturnValue(
      new Promise((_, reject) => (failDelete = reject)),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    const create = { name: 'Review question drafts' }
    const button = await screen.findByRole('button', create)
    // Start over is pending; the create conflicts and reloads in place, and
    // that load's example is held. The DELETE then fails.
    let finishLoad: () => void = () => {}
    vi.mocked(getExample).mockReturnValue(
      new Promise((resolve) => (finishLoad = () => resolve(example))),
    )
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    await user.click(button)
    await act(async () => failDelete(busy()))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', create))
    await screen.findByRole('heading', {
      level: 1,
      name: 'Review question drafts',
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // The held load is older than the drafts, so it changes nothing.
    await act(async () => finishLoad())

    expect(
      screen.getByRole('heading', { level: 1, name: 'Review question drafts' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('drops a failed reset from the hand-back screen in the report', async () => {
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
    vi.mocked(completeInterview).mockResolvedValue({
      state: 'review',
      revision: 3,
    })
    vi.mocked(getReport).mockResolvedValue(makeReport())
    vi.mocked(endSession).mockRejectedValue(busy())
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Start over' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Open teacher review' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
