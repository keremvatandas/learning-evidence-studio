import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import {
  ApiError,
  type Assessment,
  type AssessmentInput,
  type Drafts,
} from '../api'
import { SetupView } from '../features/setup/SetupView'
import { drafts, example, makeAssessment } from './fixtures'

// For the tests of the teacher's setup, in the app and in SetupView alone.

export const review = { name: 'Review question drafts' }
export const offlineDrafts: Drafts = { mode: 'offline', questions: drafts }
export const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')

export const field = (name: string) => screen.getByRole('textbox', { name })

export async function editTitle(
  user: ReturnType<typeof userEvent.setup>,
  to: string,
) {
  const title = await screen.findByRole('textbox', { name: 'Title' })
  await user.clear(title)
  await user.type(title, to)
}

/** The assessment the server would store for `input`. */
export function stored(
  input: AssessmentInput,
  overrides: Partial<Assessment> = {},
): Assessment {
  return makeAssessment({
    ...input,
    goals: input.goals.map((goal, index) => ({
      id: `goal-${index}`,
      position: index + 1,
      text: goal.text,
    })),
    ...overrides,
  })
}

export function renderSetup(assessment: Assessment | null = null) {
  const onStored = vi.fn()
  const onDrafted = vi.fn()
  const user = userEvent.setup()
  const view = (current: Assessment | null) => (
    <SetupView
      content={assessment ?? example}
      assessment={current}
      onStored={onStored}
      onDrafted={onDrafted}
    />
  )
  const { rerender } = render(view(assessment))
  /** Another tab or window stored `next`, and the shell loaded it. */
  const storeElsewhere = (next: Assessment) => rerender(view(next))
  return { user, onStored, onDrafted, storeElsewhere }
}
