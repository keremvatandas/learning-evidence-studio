import type { AssessmentInput } from '../../api'

/** The setup's fields; the goals are one field, their texts in order. */
export const SETUP_FIELDS = [
  'title',
  'sourceFilename',
  'sourceText',
  'goals',
] as const

export type SetupField = (typeof SETUP_FIELDS)[number]

/** The values a setup request carries, without stored ids or positions. */
export function setupInput(from: AssessmentInput): AssessmentInput {
  return {
    title: from.title,
    sourceFilename: from.sourceFilename,
    sourceText: from.sourceText,
    goals: from.goals.map(({ text }) => ({ text })),
  }
}

function sameField(field: SetupField, a: AssessmentInput, b: AssessmentInput) {
  if (field !== 'goals') return a[field] === b[field]
  return (
    a.goals.length === b.goals.length &&
    a.goals.every((goal, index) => goal.text === b.goals[index].text)
  )
}

export function sameSetup(a: AssessmentInput, b: AssessmentInput): boolean {
  return SETUP_FIELDS.every((field) => sameField(field, a, b))
}

/**
 * The fields on which `setups` disagree. When several creates of this form
 * lost their answers, any of them may be what was stored, so on these fields
 * the base of a merge is unknown.
 */
export function unsettledFields(
  setups: readonly AssessmentInput[],
): SetupField[] {
  return SETUP_FIELDS.filter((field) =>
    setups.some((setup) => !sameField(field, setup, setups[0])),
  )
}

/**
 * Brings a newer stored setup (`theirs`) into the form (`mine`), both changed
 * from `base`. A field changed only in the store takes the stored value; one
 * changed differently on both sides keeps the form's value, and `conflicts`
 * holds the stored one so the teacher can choose. A field in `open` (a choice
 * still pending) stays a conflict, with the newly stored value, until both
 * sides hold the same value.
 */
export function mergeSetup(
  base: AssessmentInput,
  mine: AssessmentInput,
  theirs: AssessmentInput,
  open: readonly SetupField[] = [],
): { merged: AssessmentInput; conflicts: Partial<AssessmentInput> } {
  const merged = setupInput(mine)
  const conflicts: Partial<AssessmentInput> = {}
  const stored = setupInput(theirs)
  for (const field of SETUP_FIELDS) {
    if (sameField(field, mine, theirs)) continue
    const pending = open.includes(field)
    if (!pending && sameField(field, theirs, base)) continue
    const target = !pending && sameField(field, mine, base) ? merged : conflicts
    Object.assign(target, { [field]: stored[field] })
  }
  return { merged, conflicts }
}
