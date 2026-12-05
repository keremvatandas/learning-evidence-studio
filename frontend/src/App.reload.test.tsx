import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  createAssessment,
  draftQuestions,
  endSession,
  getAssessment,
  getExample,
  getReport,
  getSession,
  saveAnswer,
  saveReview,
  type Example,
  type SavedReview,
} from './api'
import {
  drafts,
  example,
  makeAssessment,
  makeReport,
  Q1,
  questions,
} from './test/fixtures'
import { freshSession, loadApplied, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
  getReport: vi.fn(),
  saveAnswer: vi.fn(),
  saveReview: vi.fn(),
}))

const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App after a conflicting write', () => {
  it('drops a load error once a later load succeeds', async () => {
    const review = makeAssessment({ state: 'review', revision: 3, questions })
    sessionIn(review)
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const rejects: ((error: unknown) => void)[] = []
    vi.mocked(saveReview).mockImplementation(
      () => new Promise<SavedReview>((_, reject) => rejects.push(reject)),
    )
    const conflict = () =>
      new ApiError(409, 'invalid_state', 'The assessment has changed.')
    const user = userEvent.setup()
    render(<App />)
    const save = (goal: RegExp) =>
      user.click(
        within(screen.getByRole('article', { name: goal })).getByRole(
          'button',
          { name: 'Save decision' },
        ),
      )
    await screen.findByRole('article', { name: /^G2/ })
    await save(/^G2/)

    // The first conflict reloads in place; the teacher saves again meanwhile.
    let failLoad: (error: unknown) => void = () => {}
    vi.mocked(getSession).mockReturnValueOnce(
      new Promise((_, reject) => (failLoad = reject)),
    )
    await act(async () => rejects[0](conflict()))
    await save(/^G2/)
    await act(async () =>
      failLoad(new ApiError(0, 'network_error', 'Cannot reach the server.')),
    )
    // The failed in-place load is reported above the report, which stays.
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach')
    expect(screen.getByRole('article', { name: /^G2/ })).toBeInTheDocument()

    // The second conflict reloads again, and this time the load succeeds.
    await act(async () => rejects[1](conflict()))

    expect(
      await screen.findByRole('article', { name: /^G2/ }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('App when the teacher moves on during a reload', () => {
  /** A create conflicts and reloads in place (held); the retry reaches drafts. */
  async function draftDuringHeldReload(load: Promise<Example>) {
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
    const user = userEvent.setup()
    render(<App />)
    const create = { name: 'Review question drafts' }
    const button = await screen.findByRole('button', create)
    vi.mocked(getExample).mockReturnValue(load)
    await user.click(button)
    await user.click(screen.getByRole('button', create))
    await screen.findByRole('heading', { level: 1, name: create.name })
  }

  it('keeps the drafts when the older load succeeds afterwards', async () => {
    let finishLoad: () => void = () => {}
    await draftDuringHeldReload(
      new Promise((resolve) => (finishLoad = () => resolve(example))),
    )

    await act(async () => finishLoad())

    expect(
      screen.getByRole('heading', { level: 1, name: 'Review question drafts' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
  })

  it('keeps the drafts when the older load fails afterwards', async () => {
    let failLoad: () => void = () => {}
    await draftDuringHeldReload(
      new Promise((_, reject) => (failLoad = () => reject(offline()))),
    )

    await act(async () => failLoad())

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Review question drafts' }),
    ).toBeInTheDocument()
  })
})

describe('App while a conflict reload is under way', () => {
  it('does not offer Start over until the reload settles', async () => {
    freshSession()
    vi.mocked(createAssessment).mockRejectedValue(
      new ApiError(409, 'assessment_exists', 'Already exists.'),
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    const create = await screen.findByRole('button', {
      name: 'Review question drafts',
    })
    // The reload has the new session (and its token) but not yet its example.
    let finishLoad: () => void = () => {}
    vi.mocked(getExample).mockReturnValue(
      new Promise((resolve) => (finishLoad = () => resolve(example))),
    )
    await user.click(create)
    await vi.waitFor(() => expect(getExample).toHaveBeenCalledTimes(2))

    const reset = screen.getByRole('button', { name: 'Start over' })
    expect(reset).toBeDisabled()
    await user.click(reset)
    expect(confirm).not.toHaveBeenCalled()
    expect(endSession).not.toHaveBeenCalled()

    await act(async () => finishLoad())
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
  })
})

describe('App when a conflict reload returns an assessment in setup', () => {
  it.each([
    [
      'another assessment',
      { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
      false,
    ],
    ['the assessment at a newer revision', { revision: 2 }, false],
    ['the same assessment and revision', {}, true],
  ])(
    'keeps the drafts only for the same revision: %s',
    async (_, change, kept) => {
      sessionIn(makeAssessment())
      vi.mocked(draftQuestions).mockResolvedValue({
        mode: 'offline',
        questions: drafts,
      })
      vi.mocked(approveQuestions).mockRejectedValue(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      const user = userEvent.setup()
      render(<App />)
      const review = { level: 1, name: 'Review question drafts' }
      await user.click(await screen.findByRole('button', { name: review.name }))
      await screen.findByRole('heading', review)

      sessionIn(makeAssessment({ title: 'Reloaded title', ...change }))
      const approve = { name: 'Approve and start interview' }
      await user.click(screen.getByRole('button', approve))
      await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
      await loadApplied()

      const setup = { level: 1, name: 'Set up an assessment' }
      expect(screen.queryByRole('heading', setup) === null).toBe(kept)
      expect(screen.queryByRole('heading', review) !== null).toBe(kept)
      expect(screen.queryByRole('button', approve) !== null).toBe(kept)
      expect(approveQuestions).toHaveBeenCalledOnce()
    },
  )
})

describe('App when the reload after a conflict fails', () => {
  it('keeps the unsaved answer and retries the load in place', async () => {
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    vi.mocked(saveAnswer)
      .mockRejectedValueOnce(
        new ApiError(409, 'invalid_state', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce({
        questionId: Q1,
        status: 'answered',
        text: 'My answer',
        answeredAt: '2026-12-04T09:10:00Z',
      })
    const user = userEvent.setup()
    render(<App />)
    const answer = await screen.findByRole('textbox', { name: 'Your answer' })
    await user.type(answer, 'My answer')

    vi.mocked(getSession).mockRejectedValueOnce(offline())
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue(
      'My answer',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )

    expect(getSession).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue(
      'My answer',
    )
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    expect(saveAnswer).toHaveBeenLastCalledWith(makeAssessment().id, Q1, {
      status: 'answered',
      text: 'My answer',
    })
  })
})
