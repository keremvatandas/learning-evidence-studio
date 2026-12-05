import type { AssessmentState } from './api'

// The browser remembers the step last entered on this device, so a reload on
// a handoff screen shows it again instead of opening the next person's step.
// localStorage, not sessionStorage: a new tab must not skip the handoff either.
const KEY = 'learning-evidence-studio:entered'
const STATES: readonly unknown[] = ['setup', 'interview', 'review']

/** The state entered for assessment `id`; null if none, or storage fails. */
export function readEntered(id: string): AssessmentState | null {
  try {
    const record: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (
      typeof record === 'object' &&
      record !== null &&
      'id' in record &&
      'state' in record &&
      record.id === id &&
      STATES.includes(record.state)
    ) {
      return record.state as AssessmentState
    }
  } catch {
    // Unavailable, denied or garbage: the app enters what it finds.
  }
  return null
}

/** Remember the entered state, or forget it with null; failures are ignored. */
export function rememberEntered(
  record: { id: string; state: AssessmentState } | null,
) {
  try {
    if (record) localStorage.setItem(KEY, JSON.stringify(record))
    else localStorage.removeItem(KEY)
  } catch {
    // Without storage a reload enters what it finds, as it always did.
  }
}
