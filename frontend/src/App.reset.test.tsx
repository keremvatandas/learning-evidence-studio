import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { ApiError, draftQuestions, endSession, saveSetup } from './api'
import { drafts, makeAssessment } from './test/fixtures'
import { sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  endSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
}))

const review = { level: 1, name: 'Review question drafts' }

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App when Start over fails after the teacher came back to a screen', () => {
  it.each([
    ['an unchanged setup', ''],
    ['a changed setup', '!'],
  ])(
    'does not show the failure on a later visit to the questions: %s',
    async (_, typed) => {
      sessionIn(makeAssessment())
      vi.mocked(draftQuestions).mockResolvedValue({
        mode: 'offline',
        questions: drafts,
      })
      vi.mocked(saveSetup).mockResolvedValue(
        makeAssessment({ title: 'Changed', revision: 2 }),
      )
      let failDelete: (error: unknown) => void = () => {}
      vi.mocked(endSession).mockReturnValue(
        new Promise((_, reject) => (failDelete = reject)),
      )
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      const user = userEvent.setup()
      render(<App />)
      await user.click(await screen.findByRole('button', { name: review.name }))
      await screen.findByRole('heading', review)

      await user.click(screen.getByRole('button', { name: 'Start over' }))
      await user.click(screen.getByRole('button', { name: 'Back to setup' }))
      if (typed) {
        await user.type(screen.getByRole('textbox', { name: 'Title' }), typed)
      }
      await user.click(screen.getByRole('button', { name: review.name }))
      await screen.findByRole('heading', review)
      await act(async () =>
        failDelete(
          new ApiError(0, 'network_error', 'Cannot reach the server.'),
        ),
      )

      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Try again' }),
      ).not.toBeInTheDocument()
      expect(saveSetup).toHaveBeenCalledTimes(typed ? 1 : 0)
    },
  )
})
