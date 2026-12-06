import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  getAssessment,
  getSession,
  getDashboard,
  saveSetup,
} from './api'
import { LEAVE_PROMPT, navigate } from './router'
import {
  ASSESSMENT_ID,
  drafts,
  example,
  makeAssessment,
  TEACHER,
} from './test/fixtures'
import {
  at,
  freshSession,
  SIGNED_IN,
  SIGNED_OUT,
  sessionIn,
} from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  getDashboard: vi.fn(),
  saveSetup: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App addresses', () => {
  it('opens Your assessments at the root address', async () => {
    at('/')
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
    vi.mocked(getDashboard).mockResolvedValue({ teacher: TEACHER, items: [] })

    render(<App />)

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Your assessments',
      }),
    ).toBeInTheDocument()
    expect(location.pathname).toBe('/assessments')
  })

  it('sends a signed-out visitor from an assessment to sign in', async () => {
    at(`/assessments/${ASSESSMENT_ID}`)
    vi.mocked(getSession).mockResolvedValue(SIGNED_OUT)

    render(<App />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sign in' }),
    ).toBeInTheDocument()
    expect(location.pathname).toBe('/login')
    expect(getAssessment).not.toHaveBeenCalled()
  })

  it('names a created assessment in the address without leaving the flow', async () => {
    freshSession()
    vi.mocked(createAssessment).mockResolvedValue(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    const user = userEvent.setup()
    render(<App />)

    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Review question drafts',
      }),
    ).toBeInTheDocument()
    expect(location.pathname).toBe(`/assessments/${ASSESSMENT_ID}`)
    expect(getSession).toHaveBeenCalledOnce()
  })

  it('says when an assessment is not there and links back', async () => {
    at(`/assessments/${ASSESSMENT_ID}`)
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
    vi.mocked(getAssessment).mockRejectedValue(
      new ApiError(404, 'not_found', 'Not found.'),
    )

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This assessment does not exist, or it belongs to another account.',
    )
    expect(
      screen.getByRole('link', { name: 'Your assessments' }),
    ).toHaveAttribute('href', '/assessments')
  })

  it('goes back to Your assessments from a teacher screen', async () => {
    sessionIn(makeAssessment())
    vi.mocked(getDashboard).mockResolvedValue({ teacher: TEACHER, items: [] })
    const user = userEvent.setup()
    render(<App />)

    await user.click(
      await screen.findByRole('link', { name: 'Your assessments' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Your assessments',
      }),
    ).toBeInTheDocument()
  })

  it('asks before leaving a changed setup and stays when told to', async () => {
    sessionIn(makeAssessment())
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<App />)
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), '!')

    await user.click(screen.getByRole('link', { name: 'Your assessments' }))

    expect(confirm).toHaveBeenCalledWith(LEAVE_PROMPT)
    await waitFor(() =>
      expect(location.pathname).toBe(`/assessments/${ASSESSMENT_ID}`),
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up an assessment' }),
    ).toBeInTheDocument()
  })

  it('loads the assessment Back returns to, and saves to it', async () => {
    const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const assessments = [
      makeAssessment({ title: 'First' }),
      makeAssessment({ id: other, title: 'Second' }),
    ]
    sessionIn(assessments[0])
    vi.mocked(getAssessment).mockImplementation(async (id) => {
      const found = assessments.find((assessment) => assessment.id === id)
      if (!found) throw new ApiError(404, 'not_found', 'Not found.')
      return found
    })
    vi.mocked(getDashboard).mockResolvedValue({ teacher: TEACHER, items: [] })
    vi.mocked(saveSetup).mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByDisplayValue('First')
    await user.click(screen.getByRole('link', { name: 'Your assessments' }))
    await screen.findByRole('heading', { level: 1, name: 'Your assessments' })
    act(() => {
      navigate(`/assessments/${other}`)
    })
    await screen.findByDisplayValue('Second')

    // Straight from the second assessment back to the first.
    act(() => history.go(-2))

    expect(await screen.findByDisplayValue('First')).toBeInTheDocument()
    expect(location.pathname).toBe(`/assessments/${ASSESSMENT_ID}`)
    await user.type(screen.getByRole('textbox', { name: 'Title' }), '!')
    await user.click(
      screen.getByRole('button', { name: 'Review question drafts' }),
    )
    expect(vi.mocked(saveSetup).mock.calls[0][0]).toBe(ASSESSMENT_ID)
  })

  it('opens a new assessment again when Back returns to its address', async () => {
    freshSession()
    vi.mocked(getAssessment).mockResolvedValue(
      makeAssessment({ title: 'First' }),
    )
    vi.mocked(getDashboard).mockResolvedValue({ teacher: TEACHER, items: [] })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByDisplayValue(example.title)
    await user.click(screen.getByRole('link', { name: 'Your assessments' }))
    await screen.findByRole('heading', { level: 1, name: 'Your assessments' })
    act(() => {
      navigate(`/assessments/${ASSESSMENT_ID}`)
    })
    await screen.findByDisplayValue('First')

    // Straight from the stored assessment back to the new one.
    act(() => history.go(-2))

    expect(await screen.findByDisplayValue(example.title)).toBeInTheDocument()
    expect(screen.queryByDisplayValue('First')).not.toBeInTheDocument()
    expect(location.pathname).toBe('/assessments/new')
  })
})
