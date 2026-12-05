import { render, screen, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  createAssessment,
  draftQuestions,
  getAssessment,
  saveSetup,
} from './api'
import { drafts, makeAssessment, questions } from './test/fixtures'
import { leaveBlocked } from './test/leave'
import { freshSession, loadApplied, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
}))

const DISCARD_WARNING =
  'Saving changes here discards the questions you prepared.'
const review = { name: 'Review question drafts' }

function firstPrompt() {
  return within(screen.getByRole('group', { name: 'Q1' })).getByRole(
    'textbox',
    { name: 'Question' },
  )
}

/** From the stored example's setup to its drafts, with Q1's prompt edited. */
async function editDrafts(user: UserEvent) {
  await user.click(await screen.findByRole('button', review))
  await screen.findByRole('heading', { level: 1, name: review.name })
  await user.clear(firstPrompt())
  await user.type(firstPrompt(), 'Edited prompt')
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(draftQuestions).mockResolvedValue({
    mode: 'offline',
    questions: drafts,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App while the teacher edits the questions', () => {
  it('keeps them through Back to setup when the setup stays the same', async () => {
    sessionIn(makeAssessment())
    const user = userEvent.setup()
    render(<App />)
    await editDrafts(user)

    await user.click(screen.getByRole('button', { name: 'Back to setup' }))
    expect(screen.getByText(DISCARD_WARNING)).toBeInTheDocument()
    await user.click(screen.getByRole('button', review))

    expect(await screen.findByDisplayValue('Edited prompt')).toBe(firstPrompt())
    expect(saveSetup).not.toHaveBeenCalled()
  })

  it('discards them when the setup changes', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup).mockResolvedValue(
      makeAssessment({ title: 'Changed', revision: 2 }),
    )
    const user = userEvent.setup()
    render(<App />)
    await editDrafts(user)

    await user.click(screen.getByRole('button', { name: 'Back to setup' }))
    expect(screen.getByText(DISCARD_WARNING)).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Title' }), '!')
    await user.click(screen.getByRole('button', review))

    await screen.findByRole('heading', { level: 1, name: review.name })
    expect(firstPrompt()).toHaveValue(drafts[0].prompt)
  })

  it('keeps them through a conflict reload at the same revision', async () => {
    sessionIn(makeAssessment())
    vi.mocked(approveQuestions).mockRejectedValue(
      new ApiError(409, 'stale_revision', 'The assessment has changed.'),
    )
    const user = userEvent.setup()
    render(<App />)
    await editDrafts(user)

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
    await loadApplied()

    expect(firstPrompt()).toHaveValue('Edited prompt')
  })

  it('asks before leaving only while there is something to lose', async () => {
    freshSession()
    vi.mocked(createAssessment).mockResolvedValue(makeAssessment())
    vi.mocked(approveQuestions).mockResolvedValue({
      state: 'interview',
      revision: 2,
      questions,
    })
    const user = userEvent.setup()
    render(<App />)
    const title = await screen.findByRole('textbox', { name: 'Title' })
    expect(leaveBlocked()).toBe(false)

    await user.type(title, '!')
    expect(leaveBlocked()).toBe(true)
    await user.type(title, '{Backspace}')
    expect(leaveBlocked()).toBe(false)

    await user.click(screen.getByRole('button', review))
    await screen.findByRole('heading', { level: 1, name: review.name })
    expect(leaveBlocked()).toBe(false)
    await user.type(firstPrompt(), '!')
    expect(leaveBlocked()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Back to setup' }))
    expect(leaveBlocked()).toBe(true)

    await user.click(screen.getByRole('button', review))
    await user.click(
      await screen.findByRole('button', {
        name: 'Approve and start interview',
      }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Hand the device to the student',
    })
    expect(leaveBlocked()).toBe(false)
  })
})
