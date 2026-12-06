import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import {
  copyAssessmentForStudent,
  createStudentCode,
  getAISettings,
  getAssessment,
  getReport,
  getSession,
  getStudentAssessment,
  loginStudent,
  saveAISettings,
  saveStudentAnswer,
  testAIConnection,
} from './api'
import {
  ASSESSMENT_ID,
  makeAssessment,
  makeReport,
  questions,
} from './test/fixtures'
import { at, SIGNED_IN, SIGNED_OUT } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  copyAssessmentForStudent: vi.fn(),
  createStudentCode: vi.fn(),
  getAISettings: vi.fn(),
  getAssessment: vi.fn(),
  getReport: vi.fn(),
  getSession: vi.fn(),
  getStudentAssessment: vi.fn(),
  loginStudent: vi.fn(),
  saveAISettings: vi.fn(),
  saveStudentAnswer: vi.fn(),
  testAIConnection: vi.fn(),
}))

const student = { ...SIGNED_OUT, student: { assessmentId: ASSESSMENT_ID } }

beforeEach(() => vi.resetAllMocks())

it('offers only sign-in when teacher registration is closed', async () => {
  at('/')
  vi.mocked(getSession).mockResolvedValue({
    ...SIGNED_OUT,
    registrationOpen: false,
  })
  render(<App />)

  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible()
  expect(screen.queryByText('Create an account')).not.toBeInTheDocument()
})

it('opens a clean copy for a new student after answers have been saved', async () => {
  const copiedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  at(`/assessments/${ASSESSMENT_ID}`)
  vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
  const copied = makeAssessment({
    id: copiedId,
    state: 'interview',
    questions,
  })
  vi.mocked(getAssessment)
    .mockResolvedValueOnce(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [
          {
            questionId: questions[0].id,
            status: 'answered',
            text: 'Previous student answer',
            answeredAt: '2026-12-06T15:00:00Z',
          },
        ],
      }),
    )
    .mockResolvedValue(copied)
  vi.mocked(copyAssessmentForStudent).mockResolvedValue(copied)
  const user = userEvent.setup()
  render(<App />)

  const createCode = 'Create student sign-in code'
  await user.click(
    await screen.findByRole('button', {
      name: 'New interview for another student',
    }),
  )
  expect(copyAssessmentForStudent).toHaveBeenCalledWith(ASSESSMENT_ID)
  expect(await screen.findByRole('button', { name: createCode })).toBeVisible()
  expect(location.pathname).toBe(`/assessments/${copiedId}`)
})

it('opens teacher controls for an approved assessment and shows the submitted evidence on refresh', async () => {
  at(`/assessments/${ASSESSMENT_ID}`)
  vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
  vi.mocked(getAssessment)
    .mockResolvedValueOnce(
      makeAssessment({ state: 'interview', revision: 2, questions }),
    )
    .mockResolvedValueOnce(
      makeAssessment({ state: 'interview', revision: 2, questions }),
    )
    .mockResolvedValue(
      makeAssessment({ state: 'review', revision: 3, questions }),
    )
  vi.mocked(createStudentCode).mockResolvedValue({
    code: 'A'.repeat(22),
    expiresAt: '2026-12-06T16:00:00Z',
  })
  vi.mocked(getReport).mockResolvedValue(makeReport())
  const user = userEvent.setup()
  render(<App />)

  expect(
    await screen.findByRole('heading', { name: 'Student sign-in' }),
  ).toBeVisible()
  expect(
    screen.queryByRole('textbox', { name: 'Your answer' }),
  ).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('button', { name: 'Create student sign-in code' }),
  )
  expect(createStudentCode).toHaveBeenCalledWith(ASSESSMENT_ID)
  expect(await screen.findByText('A'.repeat(22))).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Refresh assessment' }))
  await waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('heading', { name: 'Student sign-in' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Refresh assessment' }))
  expect(
    await screen.findByRole('heading', { name: 'Evidence report' }),
  ).toBeVisible()
  expect(getReport).toHaveBeenCalledWith(ASSESSMENT_ID)
})

it('opens sign-in first and gives the student a separate assessment page', async () => {
  at('/')
  vi.mocked(getSession)
    .mockResolvedValueOnce(SIGNED_OUT)
    .mockResolvedValue(student)
  vi.mocked(loginStudent).mockResolvedValue(student)
  vi.mocked(getStudentAssessment).mockResolvedValue(
    makeAssessment({ state: 'interview', revision: 2, questions }),
  )
  vi.mocked(saveStudentAnswer).mockResolvedValue({
    questionId: questions[0].id,
    status: 'answered',
    text: 'My answer',
    answeredAt: '2026-12-06T15:00:00Z',
  })
  const user = userEvent.setup()
  render(<App />)

  await user.click(await screen.findByRole('button', { name: 'Student' }))
  await user.type(
    screen.getByRole('textbox', { name: 'Sign-in code' }),
    'A'.repeat(22),
  )
  await user.click(screen.getByRole('button', { name: 'Sign in as student' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'Your answer' }),
    'My answer',
  )
  await user.click(screen.getByRole('button', { name: 'Save and continue' }))

  expect(loginStudent).toHaveBeenCalledWith('A'.repeat(22))
  expect(saveStudentAnswer).toHaveBeenCalledWith(questions[0].id, {
    status: 'answered',
    text: 'My answer',
  })
  expect(location.pathname).toBe('/student')
  expect(
    screen.queryByRole('link', { name: 'Settings' }),
  ).not.toBeInTheDocument()
})

it('redirects a signed-in student away from teacher settings', async () => {
  at('/teacher/settings')
  vi.mocked(getSession).mockResolvedValue(student)
  vi.mocked(getStudentAssessment).mockResolvedValue(
    makeAssessment({ state: 'review' }),
  )
  render(<App />)

  expect(
    await screen.findByRole('heading', { name: 'Interview submitted' }),
  ).toBeVisible()
  expect(location.pathname).toBe('/student')
  expect(getAISettings).not.toHaveBeenCalled()
})

it.each([
  ['anthropic', 'claude-test'],
  ['minimax', 'MiniMax-M4'],
] as const)(
  'lets a teacher save %s and clears the key field',
  async (provider, model) => {
    at('/teacher/settings')
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN)
    vi.mocked(getAISettings).mockResolvedValue({
      provider: 'openai',
      model: 'gpt-test',
      source: 'teacher',
    })
    vi.mocked(saveAISettings).mockResolvedValue({
      provider,
      model,
      source: 'teacher',
    })
    const user = userEvent.setup()
    render(<App />)

    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Provider' }),
      provider,
    )
    await user.type(
      screen.getByRole('textbox', { name: 'Model (optional)' }),
      model,
    )
    const key = screen.getByLabelText('API key')
    await user.type(key, 'test-key')
    await user.click(screen.getByRole('button', { name: 'Save AI settings' }))

    expect(saveAISettings).toHaveBeenCalledWith({
      provider,
      model,
      apiKey: 'test-key',
    })
    await waitFor(() => expect(key).toHaveValue(''))
    expect(screen.getByRole('status')).toHaveTextContent('AI settings saved.')
    const connections = screen.getByRole('list', {
      name: 'Configured AI connections',
    })
    const connection = within(connections).getByRole('listitem')
    expect(connection).toHaveTextContent(
      provider === 'minimax' ? 'MiniMax' : 'Anthropic (Claude)',
    )
    expect(connection).toHaveTextContent(model)
    expect(connection).toHaveTextContent('Saved · Personal key')
    expect(connection).not.toHaveTextContent('test-key')
    vi.mocked(testAIConnection).mockResolvedValue(undefined)
    await user.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(await screen.findByText('AI connection verified.')).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'New assessment' }),
    ).toHaveAttribute('href', '/assessments/new')
  },
)
