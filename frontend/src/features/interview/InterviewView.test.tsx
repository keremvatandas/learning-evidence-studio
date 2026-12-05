import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  completeInterview,
  saveAnswer,
  type Answer,
  type AnswerInput,
} from '../../api'
import {
  ASSESSMENT_ID,
  makeAssessment,
  Q1,
  Q2,
  Q3,
  questions,
} from '../../test/fixtures'
import { leaveBlocked } from '../../test/leave'
import { InterviewView } from './InterviewView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  saveAnswer: vi.fn(),
  completeInterview: vi.fn(),
}))

function answer(questionId: string, input: AnswerInput): Answer {
  return { questionId, answeredAt: '2026-12-04T09:10:00Z', ...input }
}

function renderInterview(answers: Answer[] = []) {
  const onCompleted = vi.fn()
  const assessment = makeAssessment({
    state: 'interview',
    revision: 2,
    questions,
    answers,
  })
  render(<InterviewView assessment={assessment} onCompleted={onCompleted} />)
  return { onCompleted, user: userEvent.setup() }
}

const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(saveAnswer).mockImplementation(async (_, questionId, input) =>
    answer(questionId, input),
  )
})

describe('InterviewView', () => {
  it('shows one question with its factor, goal and referenced lines', () => {
    renderInterview()

    expect(
      screen.getByRole('heading', { level: 1, name: 'Assessment interview' }),
    ).toHaveFocus()
    expect(
      screen.getByText('Question 1 of 3', { exact: false }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'Why does a missing reservation return 404?',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('G1 · Knowledge')).toBeInTheDocument()
    expect(screen.getByText('Referenced lines 3–4')).toBeInTheDocument()
    expect(answerBox()).toHaveValue('')
  })

  it('saves an answer and moves focus to the next question', async () => {
    const { user } = renderInterview()

    await user.type(answerBox(), 'The branch on line 3.')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    expect(saveAnswer).toHaveBeenCalledWith(ASSESSMENT_ID, Q1, {
      status: 'answered',
      text: 'The branch on line 3.',
    })
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'How would you handle a temporary store failure?',
      }),
    ).toHaveFocus()
    expect(
      screen.getByText('Question 2 of 3', { exact: false }),
    ).toBeInTheDocument()
    expect(screen.getByText('G2 · Application')).toBeInTheDocument()
    expect(answerBox()).toHaveValue('')
  })

  it('disables saving while it runs and keeps the text', async () => {
    vi.mocked(saveAnswer).mockReturnValue(new Promise(() => {}))
    const { user } = renderInterview()

    await user.type(answerBox(), 'Draft')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    expect(
      screen.getByRole('button', { name: 'Save and continue' }),
    ).toBeDisabled()
    expect(answerBox()).toHaveValue('Draft')
    expect(screen.getByRole('status')).toHaveTextContent('Saving…')
  })

  it('keeps the typed text when saving fails and retries on request', async () => {
    vi.mocked(saveAnswer).mockRejectedValueOnce(
      new ApiError(0, 'network_error', 'Cannot reach the server.'),
    )
    const { user } = renderInterview()

    await user.type(answerBox(), 'My careful answer')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    expect(answerBox()).toHaveValue('My careful answer')

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(saveAnswer).toHaveBeenCalledTimes(2)
    expect(vi.mocked(saveAnswer).mock.calls[1]).toEqual([
      ASSESSMENT_ID,
      Q1,
      { status: 'answered', text: 'My careful answer' },
    ])
    expect(
      await screen.findByText('Question 2 of 3', { exact: false }),
    ).toBeInTheDocument()
  })

  it('asks for text instead of saving a blank answer', async () => {
    const { user } = renderInterview()

    await user.type(answerBox(), '   ')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    expect(saveAnswer).not.toHaveBeenCalled()
    expect(answerBox()).toHaveAccessibleDescription(
      'Write an answer, or skip the question.',
    )
    expect(answerBox()).toHaveAttribute('aria-invalid', 'true')
  })

  it('skips with empty text even when something was typed', async () => {
    const { user } = renderInterview()

    await user.type(answerBox(), 'Not sure')
    await user.click(screen.getByRole('button', { name: 'Skip question' }))

    expect(saveAnswer).toHaveBeenCalledWith(ASSESSMENT_ID, Q1, {
      status: 'skipped',
      text: '',
    })
  })

  it('resumes at the first unanswered question and shows saved answers', async () => {
    const { user } = renderInterview([
      answer(Q1, { status: 'answered', text: 'Saved before reload' }),
    ])

    expect(
      screen.getByText('Question 2 of 3', { exact: false }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Previous' }))

    expect(
      screen.getByText('Question 1 of 3', { exact: false }),
    ).toBeInTheDocument()
    expect(answerBox()).toHaveValue('Saved before reload')
    expect(
      screen.queryByRole('button', { name: 'Previous' }),
    ).not.toBeInTheDocument()
  })

  it('confirms the counts and finishes the interview', async () => {
    vi.mocked(completeInterview).mockResolvedValue({
      state: 'review',
      revision: 3,
    })
    const { user, onCompleted } = renderInterview([
      answer(Q1, { status: 'answered', text: 'One' }),
      answer(Q2, { status: 'answered', text: 'Two' }),
    ])

    await user.click(screen.getByRole('button', { name: 'Skip question' }))

    expect(saveAnswer).toHaveBeenCalledWith(ASSESSMENT_ID, Q3, {
      status: 'skipped',
      text: '',
    })
    const summary = await screen.findByRole('heading', {
      level: 2,
      name: 'Ready to finish?',
    })
    expect(summary).toHaveFocus()
    expect(screen.getByText('answered')).toHaveTextContent('2 answered')

    await user.click(screen.getByRole('button', { name: 'Finish interview' }))

    expect(completeInterview).toHaveBeenCalledWith(ASSESSMENT_ID, 2)
    expect(onCompleted).toHaveBeenCalledWith({ state: 'review', revision: 3 })
  })

  it('retries with the text currently in the field', async () => {
    vi.mocked(saveAnswer).mockRejectedValueOnce(
      new ApiError(0, 'network_error', 'Cannot reach the server.'),
    )
    const { user } = renderInterview()

    await user.type(answerBox(), 'A')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    await screen.findByRole('alert')
    await user.clear(answerBox())
    await user.type(answerBox(), 'B')
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(vi.mocked(saveAnswer).mock.calls[1]).toEqual([
      ASSESSMENT_ID,
      Q1,
      { status: 'answered', text: 'B' },
    ])
  })

  it('keeps the answer read-only while it is being saved', async () => {
    vi.mocked(saveAnswer).mockReturnValue(new Promise(() => {}))
    const { user } = renderInterview()

    await user.type(answerBox(), 'Draft')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    await user.type(answerBox(), ' and more')

    expect(answerBox()).toHaveValue('Draft')
    expect(answerBox()).toHaveAttribute('readonly')
    expect(answerBox()).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Skip question' })).toBeDisabled()
  })

  it('keeps an unsaved answer when going back and forth', async () => {
    vi.mocked(saveAnswer)
      .mockImplementationOnce(async (_, questionId, input) =>
        answer(questionId, input),
      )
      .mockRejectedValueOnce(
        new ApiError(0, 'network_error', 'Cannot reach the server.'),
      )
    const { user } = renderInterview()

    await user.type(answerBox(), 'First answer')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    await screen.findByText('Question 2 of 3', { exact: false })
    await user.type(answerBox(), 'Unsaved second answer')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    await screen.findByRole('alert')

    await user.click(screen.getByRole('button', { name: 'Previous' }))
    expect(answerBox()).toHaveValue('First answer')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    await screen.findByText('Question 2 of 3', { exact: false })
    expect(answerBox()).toHaveValue('Unsaved second answer')
  })

  it('asks before leaving only while an answer differs from what is saved', async () => {
    const { user } = renderInterview()
    expect(leaveBlocked()).toBe(false)

    await user.type(answerBox(), 'A')
    expect(leaveBlocked()).toBe(true)
    await user.clear(answerBox())
    expect(leaveBlocked()).toBe(false)

    await user.type(answerBox(), 'First answer')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))
    await screen.findByText('Question 2 of 3', { exact: false })
    expect(leaveBlocked()).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Previous' }))
    await user.type(answerBox(), '!')
    expect(leaveBlocked()).toBe(true)
    await user.type(answerBox(), '{Backspace}')
    expect(leaveBlocked()).toBe(false)
  })

  it('ties a server error on the answer text to the answer field', async () => {
    vi.mocked(saveAnswer).mockRejectedValueOnce(
      new ApiError(
        422,
        'validation_error',
        'An answer must not be blank.',
        'text',
      ),
    )
    const { user } = renderInterview()

    await user.type(answerBox(), 'Looks fine here')
    await user.click(screen.getByRole('button', { name: 'Save and continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An answer must not be blank.',
    )
    expect(answerBox()).toBeInvalid()
    expect(answerBox()).toHaveAccessibleDescription(
      'An answer must not be blank.',
    )
    expect(
      screen.queryByRole('button', { name: 'Try again' }),
    ).not.toBeInTheDocument()
  })
})
