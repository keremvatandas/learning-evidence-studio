import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { ApiError, createAssessment, draftQuestions, saveSetup } from './api'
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

it('keeps existing question edits after a failed AI call and replaces them on a successful retry', async () => {
  sessionIn(makeAssessment())
  const generated = drafts.map((draft, index) => ({
    ...draft,
    prompt: `AI question ${index + 1}?`,
  }))
  let rejectGeneration: (error: ApiError) => void = () => {}
  vi.mocked(draftQuestions)
    .mockResolvedValueOnce({ ...offlineDrafts, aiAvailable: true })
    .mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectGeneration = reject)),
    )
    .mockResolvedValueOnce({
      mode: 'ai',
      questions: generated,
      aiAvailable: true,
    })
  const confirm = vi
    .spyOn(window, 'confirm')
    .mockReturnValueOnce(false)
    .mockReturnValue(true)
  const user = userEvent.setup()
  render(<App />)

  await user.click(await screen.findByRole('button', review))
  const generate = await screen.findByRole('button', {
    name: 'Generate with AI',
  })
  const firstQuestion = (
    await screen.findAllByRole('textbox', { name: 'Question' })
  )[0]
  await user.type(firstQuestion, ' Please justify your answer.')
  await user.click(generate)
  expect(draftQuestions).toHaveBeenCalledOnce()

  await user.click(generate)
  expect(screen.getByText('Generating questions with AI…')).toBeVisible()
  expect(generate).toBeDisabled()
  expect(
    screen.getByRole('button', { name: 'Approve and start interview' }),
  ).toBeDisabled()
  await act(async () => {
    rejectGeneration(
      new ApiError(503, 'ai_unavailable', 'AI generation is unavailable.'),
    )
  })
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'AI generation is unavailable.',
  )
  expect(
    screen.queryByText('Generating questions with AI…'),
  ).not.toBeInTheDocument()
  expect(firstQuestion).toHaveValue(
    `${drafts[0].prompt} Please justify your answer.`,
  )
  expect(confirm).toHaveBeenCalledWith(
    'Replace your question edits with new AI drafts?',
  )
  expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 1, 'ai')

  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('AI-generated question set')).toBeVisible()
  expect(screen.getByText('AI drafts are ready to review.')).toBeInTheDocument()
  expect(firstQuestion).toHaveValue('AI question 1?')
  expect(
    screen.getByRole('button', { name: 'Approve and start interview' }),
  ).toBeEnabled()
})

describe('App when drafting fails after the setup was stored', () => {
  it('starts AI generation from a new assessment and retries in the same mode', async () => {
    freshSession()
    let finishCreate: (
      assessment: ReturnType<typeof makeAssessment>,
    ) => void = () => {}
    vi.mocked(createAssessment).mockImplementationOnce(
      () => new Promise((resolve) => (finishCreate = resolve)),
    )
    let rejectGeneration: (error: ApiError) => void = () => {}
    vi.mocked(draftQuestions)
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (rejectGeneration = reject)),
      )
      .mockResolvedValueOnce({
        mode: 'ai',
        questions: drafts,
        aiAvailable: true,
      })
    const user = userEvent.setup()
    render(<App />)

    await user.click(
      await screen.findByRole('button', { name: 'Generate with AI' }),
    )
    expect(screen.getByText('Saving the assessment…')).toBeVisible()
    expect(draftQuestions).not.toHaveBeenCalled()
    await act(async () => finishCreate(makeAssessment()))
    expect(screen.getByText('Generating questions with AI…')).toBeVisible()
    expect(screen.queryByText('Saving the assessment…')).not.toBeInTheDocument()
    await act(async () => {
      rejectGeneration(
        new ApiError(
          503,
          'ai_unavailable',
          'Connect an AI provider in Settings, then try again.',
        ),
      )
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Connect an AI provider',
    )
    expect(
      screen.queryByText('Generating questions with AI…'),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'AI settings' })).toHaveAttribute(
      'href',
      '/teacher/settings',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(createAssessment).toHaveBeenCalledOnce()
    expect(draftQuestions).toHaveBeenCalledTimes(2)
    expect(draftQuestions).toHaveBeenNthCalledWith(1, ASSESSMENT_ID, 1, 'ai')
    expect(draftQuestions).toHaveBeenNthCalledWith(2, ASSESSMENT_ID, 1, 'ai')
    expect(await screen.findByText('AI-generated question set')).toBeVisible()
  })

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
