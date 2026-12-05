import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  getReport,
  getSession,
  saveReview,
  type SavedReview,
} from './api'
import { makeAssessment, makeReport, questions } from './test/fixtures'
import { sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  getReport: vi.fn(),
  saveReview: vi.fn(),
}))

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
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach')

    // The second conflict reloads again, and this time the load succeeds.
    await act(async () => rejects[1](conflict()))

    expect(
      await screen.findByRole('article', { name: /^G2/ }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
