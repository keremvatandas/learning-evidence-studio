import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  deleteAssessment,
  getSession,
  getDashboard,
  logout,
  type AssessmentSummary,
  type Dashboard,
} from '../../api'
import { ASSESSMENT_ID, TEACHER } from '../../test/fixtures'
import { at, SIGNED_IN, SIGNED_OUT } from '../../test/session'
import { DashboardView, deletePrompt } from './DashboardView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  getSession: vi.fn(),
  getDashboard: vi.fn(),
  deleteAssessment: vi.fn(),
  logout: vi.fn(),
}))

const OTHER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const CSRF_FAILED = new ApiError(
  403,
  'csrf_failed',
  'Missing or invalid CSRF token.',
)
const PROMPT =
  'Delete “Reservation lookup”? This also deletes its learning goals, 3 questions, 2 answers, and 2 decisions. You cannot undo this.'

function summary(
  overrides: Partial<AssessmentSummary> = {},
): AssessmentSummary {
  return {
    id: ASSESSMENT_ID,
    title: 'Reservation lookup',
    state: 'review',
    revision: 3,
    createdAt: '2026-12-04T09:00:00Z',
    questionCount: 3,
    answerCount: 2,
    decisionCount: 2,
    ...overrides,
  }
}

function dashboard(...items: AssessmentSummary[]): Dashboard {
  return { teacher: TEACHER, items }
}

beforeEach(() => {
  vi.resetAllMocks()
  at('/assessments')
  vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function deleteFirst(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: 'Delete Reservation lookup' }),
  )
}

describe('DashboardView', () => {
  it('lists the teacher’s assessments with their step and a link to each', async () => {
    vi.mocked(getDashboard).mockResolvedValue(
      dashboard(
        summary(),
        summary({
          id: OTHER,
          title: 'Loops',
          state: 'setup',
          questionCount: 0,
        }),
      ),
    )

    render(<DashboardView />)

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Your assessments',
      }),
    ).toHaveFocus()
    expect(screen.getByText(/Signed in as ada@example.com/)).toBeInTheDocument()
    const items = within(
      screen.getByRole('list', { name: 'Assessments' }),
    ).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(
      within(items[0]).getByRole('link', { name: 'Reservation lookup' }),
    ).toHaveAttribute('href', `/assessments/${ASSESSMENT_ID}`)
    expect(items[0]).toHaveTextContent('In review')
    expect(items[1]).toHaveTextContent('Setting up')
  })

  it('says when there are none and opens a new one', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard())
    const user = userEvent.setup()
    render(<DashboardView />)

    expect(await screen.findByText('No assessments yet.')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'New assessment' }))

    expect(location.pathname).toBe('/assessments/new')
  })

  it('deletes after a confirmation that names what is lost', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard(summary()))
    vi.mocked(deleteAssessment).mockResolvedValue()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<DashboardView />)

    await deleteFirst(user)

    expect(confirm).toHaveBeenCalledWith(PROMPT)
    expect(deleteAssessment).toHaveBeenCalledWith(ASSESSMENT_ID)
    expect(await screen.findByText('No assessments yet.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Deleted “Reservation lookup”.',
    )
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('keeps the assessment when the confirmation is cancelled', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard(summary()))
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<DashboardView />)

    await deleteFirst(user)

    expect(deleteAssessment).not.toHaveBeenCalled()
    expect(
      screen.getByRole('link', { name: 'Reservation lookup' }),
    ).toBeInTheDocument()
  })

  it('treats an assessment already deleted elsewhere as deleted', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard(summary()))
    vi.mocked(deleteAssessment).mockRejectedValue(
      new ApiError(404, 'not_found', 'Not found.'),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<DashboardView />)

    await deleteFirst(user)

    expect(await screen.findByText('No assessments yet.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a failed delete and keeps the assessment', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard(summary()))
    vi.mocked(deleteAssessment).mockRejectedValue(
      new ApiError(0, 'network_error', 'Cannot reach the server.'),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<DashboardView />)

    await deleteFirst(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    expect(
      screen.getByRole('link', { name: 'Reservation lookup' }),
    ).toBeInTheDocument()
  })

  it('sends a visitor who is not signed in to sign in', async () => {
    vi.mocked(getDashboard).mockResolvedValue(null)

    render(<DashboardView />)

    await waitFor(() => expect(location.pathname).toBe('/login'))
  })

  it('signs out', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard())
    vi.mocked(logout).mockResolvedValue()
    const user = userEvent.setup()
    render(<DashboardView />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    expect(logout).toHaveBeenCalledOnce()
    await waitFor(() => expect(location.pathname).toBe('/login'))
  })

  it('signs out with the current token after another tab replaced the session', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard())
    vi.mocked(logout).mockRejectedValueOnce(CSRF_FAILED).mockResolvedValueOnce()
    const user = userEvent.setup()
    render(<DashboardView />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    await waitFor(() => expect(location.pathname).toBe('/login'))
    expect(getSession).toHaveBeenCalledOnce()
    expect(logout).toHaveBeenCalledTimes(2)
  })

  it('goes to sign in when another tab already signed out', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard())
    vi.mocked(getSession).mockResolvedValue(SIGNED_OUT)
    vi.mocked(logout).mockRejectedValueOnce(CSRF_FAILED)
    const user = userEvent.setup()
    render(<DashboardView />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    await waitFor(() => expect(location.pathname).toBe('/login'))
    expect(logout).toHaveBeenCalledOnce()
  })

  it('shows the new account when another tab signed in as someone else', async () => {
    const teacher = { id: OTHER, email: 'grace@example.com' }
    vi.mocked(getDashboard)
      .mockResolvedValueOnce(dashboard(summary()))
      .mockResolvedValueOnce({ teacher, items: [] })
    vi.mocked(getSession).mockResolvedValue({ csrfToken: 'new', teacher })
    vi.mocked(logout).mockRejectedValueOnce(CSRF_FAILED)
    const user = userEvent.setup()
    render(<DashboardView />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    expect(
      await screen.findByText(/Signed in as grace@example.com/),
    ).toBeVisible()
    expect(screen.queryByText('Reservation lookup')).not.toBeInTheDocument()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.pathname).toBe('/assessments')
  })

  it('shows a failed sign-out and stays', async () => {
    vi.mocked(getDashboard).mockResolvedValue(dashboard())
    vi.mocked(logout).mockRejectedValue(
      new ApiError(0, 'network_error', 'Cannot reach the server.'),
    )
    const user = userEvent.setup()
    render(<DashboardView />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    expect(location.pathname).toBe('/assessments')
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
  })

  it('keeps actions disabled until the list refreshed after a stale token arrives', async () => {
    const loops = summary({ id: OTHER, title: 'Loops' })
    let resolveList!: (result: Dashboard) => void
    vi.mocked(getDashboard)
      .mockResolvedValueOnce(dashboard(summary(), loops))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveList = resolve
        }),
      )
    vi.mocked(deleteAssessment)
      .mockRejectedValueOnce(CSRF_FAILED)
      .mockResolvedValueOnce()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<DashboardView />)

    await deleteFirst(user)

    await waitFor(() => expect(getDashboard).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'Delete Loops' })).toBeDisabled()

    await act(async () => resolveList(dashboard(summary(), loops)))
    await user.click(screen.getByRole('button', { name: 'Delete Loops' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Deleted “Loops”.',
    )
    expect(
      screen.queryByRole('link', { name: 'Loops' }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Reservation lookup' }),
    ).toBeInTheDocument()
  })
})

describe('deletePrompt', () => {
  it('names only what the assessment holds', () => {
    expect(
      deletePrompt(
        summary({
          title: 'Loops',
          questionCount: 0,
          answerCount: 0,
          decisionCount: 0,
        }),
      ),
    ).toBe(
      'Delete “Loops”? This also deletes its learning goals. You cannot undo this.',
    )
    expect(deletePrompt(summary())).toBe(PROMPT)
  })
})
