import { vi } from 'vitest'
import { getAssessment, getExample, getSession, type Assessment } from '../api'
import { example } from './fixtures'

// For tests that mock '../api': what the next session load returns.

/** A session without an assessment, as after Start over. */
export function freshSession() {
  vi.mocked(getSession).mockResolvedValue({ csrfToken: 't', assessment: null })
  vi.mocked(getExample).mockResolvedValue(example)
}

/** A session that owns `assessment`. */
export function sessionIn(assessment: Assessment) {
  const { id, state, revision } = assessment
  vi.mocked(getSession).mockResolvedValue({
    csrfToken: 't',
    assessment: { id, state, revision },
  })
  vi.mocked(getAssessment).mockResolvedValue(assessment)
}
