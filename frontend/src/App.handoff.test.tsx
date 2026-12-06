import { render, screen, type RenderResult } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  approveQuestions,
  completeInterview,
  draftQuestions,
  getReport,
  startSupervisedInterview,
  type Answer,
} from './api'
import {
  ASSESSMENT_ID,
  drafts,
  makeAssessment,
  makeReport,
  Q1,
  Q2,
  Q3,
  questions,
} from './test/fixtures'
import { sessionIn, supervisedSessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  approveQuestions: vi.fn(),
  completeInterview: vi.fn(),
  getReport: vi.fn(),
  startSupervisedInterview: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'

const invalidState = () =>
  new ApiError(409, 'invalid_state', 'The assessment is not in that state.')

const ENTERED_KEY = 'learning-evidence-studio:entered'

const answered = (questionId: string): Answer => ({
  questionId,
  status: 'answered',
  text: 'Answer',
  answeredAt: '2026-12-04T09:10:00Z',
})

/** Unmount and render again, as a reload of the page does. */
function reloadPage(page: RenderResult) {
  page.unmount()
  return render(<App />)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(startSupervisedInterview).mockResolvedValue(
    makeAssessment({ state: 'interview', revision: 2, questions }),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App when an in-place reload lands in the other role’s state', () => {
  it('asks for a handback when another device is answering the interview', async () => {
    supervisedSessionIn(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [Q1, Q2, Q3].map(answered),
      }),
    )
    vi.mocked(completeInterview).mockRejectedValue(
      new ApiError(
        409,
        'student_session_active',
        'A student session is active.',
      ),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )

    expect(
      await screen.findByRole('heading', {
        name: 'Hand the device back to your teacher',
      }),
    ).toBeVisible()
    expect(
      screen.queryByRole('link', { name: 'Your assessments' }),
    ).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Open teacher controls' }),
    )
    expect(
      await screen.findByRole('button', {
        name: 'Continue with the same student on this device',
      }),
    ).toBeVisible()
  })

  it('asks the student to hand the device back before showing the report', async () => {
    supervisedSessionIn(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [Q1, Q2, Q3].map(answered),
      }),
    )
    vi.mocked(getReport).mockResolvedValue(makeReport())
    // The completion is stored but its answer is lost; the retry conflicts.
    vi.mocked(completeInterview)
      .mockRejectedValueOnce(
        new ApiError(0, 'network_error', 'Cannot reach the server.'),
      )
      .mockRejectedValueOnce(invalidState())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )
    await screen.findByRole('alert')

    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device back to your teacher',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Evidence report' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Save decision' }),
    ).not.toBeInTheDocument()
    expect(getReport).not.toHaveBeenCalled()
    // The student still holds the device: the way to the dashboard is hidden.
    expect(
      screen.queryByRole('link', { name: 'Your assessments' }),
    ).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Open teacher review' }),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toHaveFocus()
    expect(
      screen.getByRole('link', { name: 'Your assessments' }),
    ).toBeInTheDocument()
  })

  it('asks the teacher to hand the device over before showing a question', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockRejectedValue(invalidState())
    const user = userEvent.setup()
    render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Review question drafts',
    })

    // Meanwhile another tab approved the questions.
    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    await user.click(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Student sign-in',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('textbox', { name: 'Your answer' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(drafts[0].prompt)).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Start interview on this device' }),
    )
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Assessment interview',
      }),
    ).toHaveFocus()
    expect(screen.getByText(drafts[0].prompt)).toBeInTheDocument()
  })
})

describe('App when an in-place reload jumps over the interview', () => {
  it('opens the report when the teacher was waiting for a separate interview', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockRejectedValue(invalidState())
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', {
      level: 1,
      name: 'Set up an assessment',
    })

    // Meanwhile another tab ran the whole interview.
    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    await user.click(
      screen.getByRole('button', { name: 'Review question drafts' }),
    )

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Evidence report',
      }),
    ).toBeInTheDocument()
    // Whoever entered the setup holds the device: the teacher.
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(getReport).toHaveBeenCalled()
  })
})

describe('App after a reload of the page', () => {
  it('keeps the hand-back screen until the teacher opens the review', async () => {
    supervisedSessionIn(
      makeAssessment({
        state: 'interview',
        revision: 2,
        questions,
        answers: [Q1, Q2, Q3].map(answered),
      }),
    )
    vi.mocked(completeInterview).mockResolvedValue({
      state: 'review',
      revision: 3,
    })
    vi.mocked(getReport).mockResolvedValue(makeReport())
    const user = userEvent.setup()
    let page = render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Finish interview' }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Hand the device back to your teacher',
    })

    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    page = reloadPage(page)

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Hand the device back to your teacher',
      }),
    ).toBeInTheDocument()
    expect(getReport).not.toHaveBeenCalled()

    await user.click(
      screen.getByRole('button', { name: 'Open teacher review' }),
    )
    await screen.findByRole('heading', { level: 1, name: 'Evidence report' })
    reloadPage(page)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Open teacher review' }),
    ).not.toBeInTheDocument()
  })

  it('keeps the hand-over screen until the student starts', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    vi.mocked(approveQuestions).mockResolvedValue({
      state: 'interview',
      revision: 2,
      questions,
    })
    const user = userEvent.setup()
    let page = render(<App />)
    await user.click(
      await screen.findByRole('button', { name: 'Review question drafts' }),
    )
    await user.click(
      await screen.findByRole('button', {
        name: 'Approve and start interview',
      }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Student sign-in',
    })

    sessionIn(makeAssessment({ state: 'interview', revision: 2, questions }))
    page = reloadPage(page)

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Student sign-in',
      }),
    ).toBeInTheDocument()
    expect(screen.queryByText(drafts[0].prompt)).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Start interview on this device' }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Assessment interview',
    })
    reloadPage(page)

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Assessment interview',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(drafts[0].prompt)).toBeInTheDocument()
  })

  it('ignores a remembered step of another assessment', async () => {
    localStorage.setItem(
      ENTERED_KEY,
      JSON.stringify({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        state: 'interview',
      }),
    )
    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    vi.mocked(getReport).mockResolvedValue(makeReport())

    render(<App />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toBeInTheDocument()
  })

  it.each([
    ['text that is not JSON', '{not json'],
    ['a value that is not a record', '42'],
    ['an unknown state', JSON.stringify({ id: ASSESSMENT_ID, state: 'done' })],
  ])('ignores %s in storage', async (_, stored) => {
    localStorage.setItem(ENTERED_KEY, stored)
    sessionIn(makeAssessment({ state: 'review', revision: 3, questions }))
    vi.mocked(getReport).mockResolvedValue(makeReport())

    render(<App />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toBeInTheDocument()
  })
})
