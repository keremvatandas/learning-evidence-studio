import type { Assessment, DraftQuestion, Example, Question } from '../api'

export const ASSESSMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const G1 = 'b1111111-1111-4111-8111-111111111111'
export const G2 = 'b2222222-2222-4222-8222-222222222222'
export const Q1 = 'c1111111-1111-4111-8111-111111111111'
export const Q2 = 'c2222222-2222-4222-8222-222222222222'
export const Q3 = 'c3333333-3333-4333-8333-333333333333'

export const example: Example = {
  title: 'Reservation lookup',
  sourceFilename: 'reservation.py',
  sourceText:
    'def get_reservation(key):\n' +
    '    row = store.get(key)\n' +
    '    if row is None:\n' +
    '        return {"error": "missing"}, 404\n' +
    '    return {"id": row.id}, 200\n',
  goals: [
    { text: 'Explain how a missing reservation is handled.' },
    { text: 'Handle a temporary store failure.' },
  ],
}

export const drafts: DraftQuestion[] = [
  {
    goalId: G1,
    factor: 'knowledge',
    prompt: 'Why does a missing reservation return 404?',
    lineStart: 3,
    lineEnd: 4,
  },
  {
    goalId: G2,
    factor: 'application',
    prompt: 'How would you handle a temporary store failure?',
    lineStart: 2,
    lineEnd: 2,
  },
  {
    goalId: G2,
    factor: 'self_evaluation',
    prompt: 'Which assumption would your new test check?',
    lineStart: 2,
    lineEnd: 2,
  },
]

export const questions: Question[] = drafts.map((draft, index) => ({
  ...draft,
  id: [Q1, Q2, Q3][index],
  position: index + 1,
}))

export function makeAssessment(
  overrides: Partial<Assessment> = {},
): Assessment {
  return {
    ...example,
    id: ASSESSMENT_ID,
    state: 'setup',
    revision: 1,
    createdAt: '2026-12-04T09:00:00Z',
    goals: example.goals.map((goal, index) => ({
      id: [G1, G2][index],
      position: index + 1,
      text: goal.text,
    })),
    questions: [],
    answers: [],
    ...overrides,
  }
}
