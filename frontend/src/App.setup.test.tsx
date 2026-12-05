import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  getAssessment,
  getSession,
  saveSetup,
  type Assessment,
} from './api'
import { ASSESSMENT_ID, drafts, example, makeAssessment } from './test/fixtures'
import { leaveBlocked } from './test/leave'
import { freshSession, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'
const review = { name: 'Review question drafts' }
const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')
const offlineDrafts = { mode: 'offline' as const, questions: drafts }

async function editTitle(user: ReturnType<typeof userEvent.setup>, to: string) {
  const title = await screen.findByRole('textbox', { name: 'Title' })
  await user.clear(title)
  await user.type(title, to)
}

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App while the teacher edits the setup', () => {
  it('keeps what was typed through a conflict reload and saves at the new revision', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce(makeAssessment({ title: 'Edited', revision: 3 }))
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    const user = userEvent.setup()
    render(<App />)
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.type(title, 'Edited')

    // Meanwhile another tab saved the setup.
    sessionIn(makeAssessment({ revision: 2 }))
    await user.click(screen.getByRole('button', review))
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
    await act(async () => {})

    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
      ...example,
      title: 'Edited',
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 3)
    expect(
      await screen.findByRole('heading', { level: 1, name: review.name }),
    ).toBeInTheDocument()
  })

  it('goes back from the drafts to the stored setup and edits it', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions)
      .mockResolvedValueOnce({ mode: 'offline', questions: drafts })
      .mockResolvedValueOnce({ mode: 'manual', questions: [] })
    vi.mocked(saveSetup).mockResolvedValue(
      makeAssessment({ title: 'My own lesson', revision: 2 }),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', review))
    await user.click(
      await screen.findByRole('button', { name: 'Back to setup' }),
    )

    const title = screen.getByRole('textbox', { name: 'Title' })
    expect(title).toHaveValue('Reservation lookup')
    await user.clear(title)
    await user.type(title, 'My own lesson')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenCalledWith(ASSESSMENT_ID, 1, {
      ...example,
      title: 'My own lesson',
    })
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2)
    expect(
      await screen.findByText(/this assignment needs its own questions/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    ).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Back to setup' }))
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(
      'My own lesson',
    )
  })

  it('keeps what was typed when the reload after a conflict fails', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce(makeAssessment({ title: 'Edited', revision: 3 }))
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Edited')

    vi.mocked(getSession).mockRejectedValueOnce(offline())
    await user.click(screen.getByRole('button', review))

    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('button', { name: 'Start over' })).toBeDisabled()

    // Meanwhile another tab saved the setup; the retry loads it in place.
    sessionIn(makeAssessment({ revision: 2 }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
      ...example,
      title: 'Edited',
    })
  })
})

describe('App when a setup save answers after the page was reloaded', () => {
  it('keeps what the reload loaded', async () => {
    sessionIn(makeAssessment())
    let finishSave: (saved: Assessment) => void = () => {}
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)))
      .mockResolvedValue(makeAssessment({ title: 'Edited', revision: 6 }))
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Edited')
    // The conflict's reload fails, so the shell offers to load again.
    vi.mocked(getSession).mockRejectedValueOnce(offline())
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    // A second save is held while the shell loads again (a new generation).
    await user.click(screen.getByRole('button', review))
    sessionIn(makeAssessment({ title: 'Reloaded', revision: 5 }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    await act(async () =>
      finishSave(makeAssessment({ title: 'Edited', revision: 3 })),
    )

    // Neither the late save nor its drafts were applied.
    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up an assessment' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', review))
    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 5, {
      ...example,
      title: 'Edited',
    })
  })
})

describe('App when drafting fails after the setup was stored', () => {
  it('retries only the drafts, at the stored revision', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup).mockResolvedValue(
      makeAssessment({ title: 'B', revision: 2 }),
    )
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'B')

    await user.click(screen.getByRole('button', review))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(leaveBlocked()).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(saveSetup).toHaveBeenCalledOnce()
    expect(draftQuestions).toHaveBeenCalledTimes(2)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2)
    expect(
      await screen.findByRole('heading', { level: 1, name: review.name }),
    ).toBeInTheDocument()
  })

  it('saves the old values again once they differ from what is stored', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockResolvedValueOnce(makeAssessment({ title: 'B', revision: 2 }))
      .mockResolvedValueOnce(makeAssessment({ revision: 3 }))
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'B')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    await editTitle(user, example.title)
    expect(leaveBlocked()).toBe(true)
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, example)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 3)
  })

  it('does not create again when the first drafts request fails', async () => {
    freshSession()
    vi.mocked(createAssessment).mockResolvedValue(makeAssessment())
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', review))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(leaveBlocked()).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(createAssessment).toHaveBeenCalledOnce()
    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledTimes(2)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 1)
  })
})
