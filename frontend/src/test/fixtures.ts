import type {
  Assessment,
  DraftQuestion,
  Example,
  Question,
  Report,
  Teacher,
} from '../api'

export const ASSESSMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const G1 = 'b1111111-1111-4111-8111-111111111111'
export const G2 = 'b2222222-2222-4222-8222-222222222222'
export const Q1 = 'c1111111-1111-4111-8111-111111111111'
export const Q2 = 'c2222222-2222-4222-8222-222222222222'
export const Q3 = 'c3333333-3333-4333-8333-333333333333'

export const TEACHER: Teacher = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  email: 'ada@example.com',
}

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

export function makeReport(): Report {
  const { id, title, sourceFilename, sourceText } = makeAssessment()
  const [q1, q2, q3] = questions
  return {
    assessment: {
      id,
      title,
      sourceFilename,
      sourceText,
      state: 'review',
      revision: 3,
    },
    goals: [
      {
        id: G1,
        position: 1,
        text: example.goals[0].text,
        coverage: [{ questionId: Q1, factor: 'knowledge', status: 'answered' }],
        questions: [
          {
            ...q1,
            answer: {
              status: 'answered',
              text: 'The branch on line 3 returns <script>alert(1)</script>.',
              answeredAt: '2026-12-04T09:10:00Z',
            },
          },
        ],
        review: {
          decision: 'pending',
          note: '',
          citedQuestionIds: [],
          decidedAt: null,
        },
      },
      {
        id: G2,
        position: 2,
        text: example.goals[1].text,
        coverage: [
          { questionId: Q2, factor: 'application', status: 'answered' },
          { questionId: Q3, factor: 'self_evaluation', status: 'skipped' },
        ],
        questions: [
          {
            ...q2,
            answer: {
              status: 'answered',
              text: 'Retry the lookup, then return 503.',
              answeredAt: '2026-12-04T09:12:00Z',
            },
          },
          {
            ...q3,
            answer: {
              status: 'skipped',
              text: '',
              answeredAt: '2026-12-04T09:13:00Z',
            },
          },
        ],
        review: {
          decision: 'follow_up',
          note: 'Ask which failure the test simulates.',
          citedQuestionIds: [Q3],
          decidedAt: '2026-12-04T09:20:00Z',
        },
      },
    ],
  }
}
