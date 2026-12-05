import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createAssessment, draftQuestions, saveSetup } from './api'
import { ASSESSMENT_ID, drafts, example, makeAssessment } from './test/fixtures'
import { leaveBlocked } from './test/leave'
import { freshSession, sessionIn } from './test/session'
import { editTitle, offline, offlineDrafts, review } from './test/setup'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  // A create stores the id the form sent, as the mocked answers say.
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    ASSESSMENT_ID as ReturnType<typeof crypto.randomUUID>,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App while the teacher edits the setup', () => {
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
