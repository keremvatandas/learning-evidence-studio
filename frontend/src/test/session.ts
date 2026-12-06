import { screen, waitFor } from '@testing-library/react'
import { expect, vi } from 'vitest'
import {
  getAssessment,
  getExample,
  getSession,
  type Assessment,
  type Session,
} from '../api'
import { example, TEACHER } from './fixtures'
import { rememberEntered } from '../enteredStorage'

// For tests that mock '../api': the address and what the next loads return.

/** The session of a signed-in teacher. */
export const SIGNED_IN: Session = { csrfToken: 't', teacher: TEACHER }

/** A session before anyone signs in. */
export const SIGNED_OUT: Session = { csrfToken: 't', teacher: null }

/** Put the page at `path`, as if it had been opened there. */
export function at(path: string) {
  history.replaceState(null, '', path)
}

/** A signed-in teacher on a new assessment: the example in the setup form. */
export function freshSession() {
  at('/assessments/new')
  vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
  vi.mocked(getExample).mockResolvedValue(example)
}

/** A signed-in teacher with `assessment` open. */
export function sessionIn(assessment: Assessment) {
  at(`/assessments/${assessment.id}`)
  vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
  vi.mocked(getAssessment).mockResolvedValue(assessment)
}

/** A supervised interview which the teacher has already started on this device. */
export function supervisedSessionIn(assessment: Assessment) {
  sessionIn(assessment)
  rememberEntered({ id: assessment.id, state: 'interview' })
}

/**
 * Waits until the workspace has no load or write in flight, e.g. until the
 * in-place load after a conflict has settled.
 */
export async function loadApplied() {
  await waitFor(() =>
    expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'false'),
  )
}
