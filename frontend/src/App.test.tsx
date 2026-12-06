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
  saveAnswer,
  type Answer,
  type Drafts,
} from './api'
import { readEntered } from './enteredStorage'
import {
  ASSESSMENT_ID,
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
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
  saveAnswer: vi.fn(),
  completeInterview: vi.fn(),
  getReport: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'

const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')

function currentStep() {
  const steps = screen.getByRole('list', { name: 'Progress' })
  return within(steps)
    .getAllByRole('listitem')
    .find((item) => item.getAttribute('aria-current') === 'step')
}

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App', () => {
  it('announces that it is loading while the session is pending', () => {
    vi.mocked(getSession).mockReturnValue(new Promise(() => {}))

    render(<App />)

    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
  })

  it('shows an alert on failure and recovers when retried', async () => {
    vi.mocked(getSession)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce({ csrfToken: 't', assessment: null })
    vi.mocked(getExample).mockResolvedValue(example)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Set up an assessment',
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('starts a new session in step 01 as the teacher, focused on the h1', async () => {
    freshSession()

    render(<App />)

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'Set up an assessment',
    })
    expect(heading).toHaveFocus()
    expect(document.title).toBe(
      'Set up an assessment · Learning Evidence Studio',
    )
    expect(currentStep()).toHaveTextContent('Teacher prepares')
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
    // The first screen tells the whole way through before anything starts.
    expect(
      screen.getByText(/hand the device to the student/, {
        selector: '.view-lead',
      }),
    ).toHaveTextContent(
      'Check the assignment and the goals, review the questions, hand the device to the student, then decide on each goal from the answers.',
    )
  })

  it('creates, drafts and approves in order, reusing the id on retry', async () => {
    freshSession()
    const created = makeAssessment()
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(created)
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockResolvedValue({
      state: 'interview',
      revision: 2,
      questions,
    })
    const user = userEvent.setup()
    render(<App />)

    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Review question drafts',
      }),
    ).toHaveFocus()
    expect(currentStep()).toHaveTextContent('Teacher prepares')
    const [first, second] = vi.mocked(createAssessment).mock.calls
    expect(second[0]).toBe(first[0])
    expect(second[1]).toEqual(example)
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 1)

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    expect(approveQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 1, drafts)
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device to the student',
      }),
    ).toHaveFocus()
    expect(currentStep()).toHaveTextContent('Student answers')
    // The teacher still holds the device.
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Start over' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Start interview' }))

    expect(
      screen.getByRole('heading', { level: 1, name: 'Assessment interview' }),
    ).toHaveFocus()
    expect(screen.getByText('Student')).toBeInTheDocument()
    const order = [createAssessment, draftQuestions, approveQuestions].map(
      (fn) => vi.mocked(fn).mock.invocationCallOrder.at(-1),
    )
    expect(order).toEqual([...order].sort())
  })

  it('continues an assessment still in setup from the drafts', async () => {
    sessionIn(makeAssessment({ title: 'Stored title', revision: 4 }))
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByDisplayValue('Stored title')).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Review question drafts' }),
    )

    expect(
      await screen.findByRole('heading', { name: 'Review question drafts' }),
    ).toBeInTheDocument()
    expect(createAssessment).not.toHaveBeenCalled()
    expect(getExample).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 4)
  })

  it('starts over after confirmation with a fresh session', async () => {
    sessionIn(makeAssessment({ title: 'Stored title' }))
    vi.mocked(endSession).mockResolvedValue()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByDisplayValue('Stored title')

    vi.mocked(getSession).mockResolvedValue({
      csrfToken: 't',
      assessment: null,
    })
    vi.mocked(getExample).mockResolvedValue(example)
    await user.click(screen.getByRole('button', { name: 'Start over' }))

    expect(confirm).toHaveBeenCalledOnce()
    expect(endSession).toHaveBeenCalledOnce()
    expect(await screen.findByDisplayValue(example.title)).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Stored title')).not.toBeInTheDocument()
  })

  it('forgets the remembered step once starting over succeeds', async () => {
    sessionIn(makeAssessment({ title: 'Stored title' }))
    vi.mocked(endSession).mockResolvedValue()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByDisplayValue('Stored title')
    expect(readEntered(ASSESSMENT_ID)).toBe('setup')

    freshSession()
    await user.click(screen.getByRole('button', { name: 'Start over' }))

    expect(await screen.findByDisplayValue(example.title)).toBeInTheDocument()
    expect(readEntered(ASSESSMENT_ID)).toBeNull()
  })

  it('keeps everything when starting over is cancelled', async () => {
    freshSession()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: 'Start over' }))

    expect(endSession).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue(example.title)).toBeInTheDocument()
  })

  it('goes straight to the questions after a reload in the interview', async () => {
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))

    render(<App />)

    expect(
      await screen.findByRole('heading', { name: 'Assessment interview' }),
    ).toHaveFocus()
    expect(currentStep()).toHaveTextContent('Student answers')
    expect(screen.getByText('Student')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Start over' }),
    ).not.toBeInTheDocument()
  })

  it('asks the student to hand the device back after finishing', async () => {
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
    const user = userEvent.setup()
    render(<App />)

    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device back to your teacher',
      }),
    ).toHaveFocus()
    expect(currentStep()).toHaveTextContent('Teacher decides')
    // The student still holds the device.
    expect(screen.getByText('Student')).toBeInTheDocument()

    vi.mocked(getReport).mockResolvedValue(makeReport())
    await user.click(
      screen.getByRole('button', { name: 'Open teacher review' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toHaveFocus()
    expect(screen.getByText('Teacher')).toBeInTheDocument()
  })

  it('opens the report as the teacher in step 03 after a reload', async () => {
    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    vi.mocked(getReport).mockResolvedValue(makeReport())

    render(<App />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toHaveFocus()
    expect(currentStep()).toHaveTextContent('Teacher decides')
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
    // The report loads after its heading is shown.
    expect(
      await screen.findByRole('list', { name: 'Teacher decisions' }),
    ).toBeInTheDocument()
    expect(getReport).toHaveBeenCalledWith(ASSESSMENT_ID)
  })

  it('follows the server after a conflict on approval', async () => {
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
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await screen.findByRole('heading', { name: 'Review question drafts' })

    // Meanwhile another tab approved the questions.
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    // The device is still with the teacher, so it asks to hand it over first.
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device to the student',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(currentStep()).toHaveTextContent('Student answers')
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(approveQuestions).toHaveBeenCalledOnce()
  })

  it('follows the server after a conflict on saving an answer', async () => {
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    vi.mocked(saveAnswer).mockRejectedValue(
      new ApiError(409, 'invalid_state', 'Cannot answer while in review.'),
    )
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const user = userEvent.setup()
    render(<App />)
    await user.type(
      await screen.findByRole('textbox', { name: 'Your answer' }),
      'Late answer',
    )

    // Meanwhile the interview was finished elsewhere.
    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    // The device is still with the student, so it asks to hand it back first.
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device back to your teacher',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('Student')).toBeInTheDocument()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(saveAnswer).toHaveBeenCalledOnce()
  })

  it('ignores a response that belongs to the session before Start over', async () => {
    sessionIn(makeAssessment({ title: 'Stored title' }))
    let releaseDrafts: (value: Drafts) => void = () => {}
    vi.mocked(draftQuestions).mockReturnValue(
      new Promise((resolve) => (releaseDrafts = resolve)),
    )
    vi.mocked(endSession).mockResolvedValue()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )

    freshSession()
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    expect(await screen.findByDisplayValue(example.title)).toBeInTheDocument()
    await act(async () => releaseDrafts({ mode: 'offline', questions: drafts }))

    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up an assessment' }),
    ).toBeInTheDocument()
    expect(screen.getByDisplayValue(example.title)).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Stored title')).not.toBeInTheDocument()
  })

  it('sends one DELETE however often Start over is clicked', async () => {
    freshSession()
    vi.mocked(endSession).mockReturnValue(new Promise(() => {}))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)

    await user.dblClick(
      await screen.findByRole('button', { name: 'Start over' }),
    )

    expect(endSession).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeDisabled()
  })

  it('does not offer Start over while a write is in flight', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )

    await user.click(
      await screen.findByRole('button', {
        name: 'Approve and start interview',
      }),
    )

    expect(screen.getByRole('button', { name: 'Start over' })).toBeDisabled()
  })
})
