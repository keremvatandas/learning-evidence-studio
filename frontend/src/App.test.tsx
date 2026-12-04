import { render, screen, within } from '@testing-library/react'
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
  getSession,
} from './api'
import {
  ASSESSMENT_ID,
  drafts,
  example,
  makeAssessment,
  questions,
} from './test/fixtures'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
}))

const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')

function freshSession() {
  vi.mocked(getSession).mockResolvedValue({ csrfToken: 't', assessment: null })
  vi.mocked(getExample).mockResolvedValue(example)
}

function sessionIn(assessment: ReturnType<typeof makeAssessment>) {
  const { id, state, revision } = assessment
  vi.mocked(getSession).mockResolvedValue({
    csrfToken: 't',
    assessment: { id, state, revision },
  })
  vi.mocked(getAssessment).mockResolvedValue(assessment)
}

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
    expect(currentStep()).toHaveTextContent('Teacher setup')
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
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
    expect(currentStep()).toHaveTextContent('Teacher setup')
    const [first, second] = vi.mocked(createAssessment).mock.calls
    expect(second[0]).toBe(first[0])
    expect(second[1]).toEqual(example)
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 1)

    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    expect(approveQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 1, drafts)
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

    expect(await screen.findByText('Stored title')).toBeInTheDocument()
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
    await screen.findByText('Stored title')

    vi.mocked(getSession).mockResolvedValue({
      csrfToken: 't',
      assessment: null,
    })
    vi.mocked(getExample).mockResolvedValue(example)
    await user.click(screen.getByRole('button', { name: 'Start over' }))

    expect(confirm).toHaveBeenCalledOnce()
    expect(endSession).toHaveBeenCalledOnce()
    expect(await screen.findByText(example.title)).toBeInTheDocument()
    expect(screen.queryByText('Stored title')).not.toBeInTheDocument()
  })

  it('keeps everything when starting over is cancelled', async () => {
    freshSession()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: 'Start over' }))

    expect(endSession).not.toHaveBeenCalled()
    expect(screen.getByText(example.title)).toBeInTheDocument()
  })
})
