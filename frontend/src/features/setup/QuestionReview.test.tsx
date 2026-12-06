import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  approveQuestions,
  type DraftQuestion,
  type InterviewStarted,
} from '../../api'
import {
  drafts,
  example,
  G1,
  G2,
  makeAssessment,
  questions,
} from '../../test/fixtures'
import { QuestionReview } from './QuestionReview'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  approveQuestions: vi.fn(),
}))

const assessment = makeAssessment({ revision: 2 })
const approve = { name: 'Approve and start interview' }
const started: InterviewStarted = {
  state: 'interview',
  revision: 3,
  questions,
}

/** Holds the questions like the app shell does. */
function renderReview(
  initial: DraftQuestion[] = drafts,
  mode: 'offline' | 'manual' = 'offline',
) {
  const onApproved = vi.fn()
  const onBack = vi.fn()
  function Shell() {
    const [current, setCurrent] = useState(initial)
    return (
      <QuestionReview
        assessment={assessment}
        mode={mode}
        questions={current}
        onGenerated={vi.fn()}
        onChange={setCurrent}
        onApproved={onApproved}
        onBack={onBack}
      />
    )
  }
  render(<Shell />)
  return { user: userEvent.setup(), onApproved, onBack }
}

const card = (label: string) => screen.getByRole('group', { name: label })
const control = (label: string, name: string) =>
  within(card(label)).getByRole(
    name === 'Question'
      ? 'textbox'
      : name.endsWith('line')
        ? 'spinbutton'
        : 'combobox',
    { name },
  )

it('says what approving does before the teacher approves', () => {
  renderReview()

  expect(screen.getByRole('button', approve)).toHaveAccessibleDescription(
    expect.stringContaining(
      'Approving locks the questions and the assignment. Then hand the device to the student.',
    ),
  )
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe('QuestionReview', () => {
  it('shows each draft as an editable card', () => {
    renderReview()

    const list = screen.getByRole('list', { name: 'Question drafts' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(control('Q1', 'Learning goal')).toHaveValue(G1)
    expect(
      within(control('Q1', 'Learning goal')).getByRole('option', {
        name: `G1 · ${example.goals[0].text}`,
      }),
    ).toBeInTheDocument()
    expect(control('Q3', 'Factor')).toHaveValue('self_evaluation')
    expect(control('Q1', 'Question')).toHaveValue(drafts[0].prompt)
    expect(control('Q1', 'Question')).toHaveAttribute('maxLength', '500')
    expect(control('Q1', 'First line')).toHaveValue(3)
    expect(control('Q1', 'Last line')).toHaveValue(4)
    expect(control('Q1', 'Last line')).toHaveAttribute('max', '5')
    expect(control('Q1', 'First line')).toHaveAttribute('min', '1')
  })

  it('approves exactly what is on screen', async () => {
    vi.mocked(approveQuestions).mockResolvedValue(started)
    const suggested: DraftQuestion = {
      ...drafts[1],
      difficulty: 'basic',
      factor: 'situated_understanding',
    }
    const { user, onApproved } = renderReview([drafts[0], suggested, drafts[2]])

    expect(control('Q2', 'Difficulty')).toHaveValue('basic')
    await user.selectOptions(control('Q2', 'Learning goal'), G1)
    await user.selectOptions(control('Q2', 'Factor'), 'Application')
    await user.selectOptions(control('Q2', 'Difficulty'), 'Advanced')
    await user.clear(control('Q2', 'Question'))
    await user.type(control('Q2', 'Question'), 'What would you retry?')
    await user.clear(control('Q2', 'First line'))
    await user.type(control('Q2', 'First line'), '1')
    await user.clear(control('Q2', 'Last line'))
    await user.type(control('Q2', 'Last line'), '5')
    await user.click(screen.getByRole('button', approve))

    expect(approveQuestions).toHaveBeenCalledWith(assessment.id, 2, [
      drafts[0],
      {
        goalId: G1,
        factor: 'application',
        difficulty: 'advanced',
        prompt: 'What would you retry?',
        lineStart: 1,
        lineEnd: 5,
      },
      drafts[2],
    ])
    expect(onApproved).toHaveBeenCalledWith(started)
  })

  it('adds questions up to five, focusing each new one', async () => {
    const { user } = renderReview()
    const add = { name: 'Add question' }

    await user.click(screen.getByRole('button', add))
    expect(control('Q4', 'Question')).toHaveFocus()
    expect(control('Q4', 'Question')).toHaveValue('')
    expect(control('Q4', 'Factor')).toHaveValue('knowledge')
    expect(control('Q4', 'First line')).toHaveValue(1)
    expect(control('Q4', 'Last line')).toHaveValue(1)
    await user.click(screen.getByRole('button', add))

    expect(control('Q5', 'Question')).toHaveFocus()
    expect(screen.queryByRole('button', add)).not.toBeInTheDocument()
  })

  it('gives an added question the first goal without one', async () => {
    const { user } = renderReview([drafts[1]])

    await user.click(screen.getByRole('button', { name: 'Add question' }))
    await user.click(screen.getByRole('button', { name: 'Add question' }))

    expect(control('Q2', 'Learning goal')).toHaveValue(G1)
    expect(control('Q3', 'Learning goal')).toHaveValue(G1)
  })

  it('moves focus to a neighbour, or to Add question, on removal', async () => {
    const { user } = renderReview()

    await user.click(screen.getByRole('button', { name: 'Remove Q2' }))
    expect(control('Q2', 'Question')).toHaveValue(drafts[2].prompt)
    expect(control('Q2', 'Question')).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Remove Q2' }))
    expect(control('Q1', 'Question')).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Remove Q1' }))
    expect(screen.getByRole('button', { name: 'Add question' })).toHaveFocus()
  })

  it.each([
    [
      'too few questions and a goal without one',
      [drafts[1], drafts[2]],
      'Add 1 more question. G1 has no question yet.',
    ],
    [
      'a goal without a question',
      [drafts[0], drafts[0], drafts[0]],
      'G2 has no question yet.',
    ],
    [
      'too many questions',
      [...drafts, ...drafts],
      'Remove 1 question (5 at most).',
    ],
  ])('blocks approval for %s', (_, set, reason) => {
    renderReview(set)

    expect(screen.getByText(reason)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('button', approve)).toBeDisabled()
    expect(screen.getByRole('button', approve)).toHaveAccessibleDescription(
      reason,
    )
  })

  it('blocks approval while a question has no text', async () => {
    const { user } = renderReview([], 'manual')

    for (let i = 0; i < 3; i++) {
      await user.click(screen.getByRole('button', { name: 'Add question' }))
    }
    await user.type(control('Q2', 'Question'), '   ')

    const reason = 'Q1, Q2, and Q3 need question text.'
    expect(screen.getByText(reason)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('button', approve)).toBeDisabled()
    expect(screen.getByRole('button', approve)).toHaveAccessibleDescription(
      reason,
    )

    await user.type(control('Q1', 'Question'), 'Why 404?')
    await user.type(control('Q3', 'Question'), 'Why?')
    expect(screen.getByText('Q2 needs question text.')).toBeInTheDocument()

    await user.type(control('Q2', 'Question'), 'What would you retry?')
    expect(
      screen.getByText('Add questions for: Application and Self-evaluation.'),
    ).toBeVisible()
    expect(screen.getByRole('button', approve)).toBeDisabled()
    await user.selectOptions(control('Q2', 'Factor'), 'Application')
    await user.selectOptions(control('Q3', 'Factor'), 'Self-evaluation')
    expect(screen.getByText('Ready to approve.')).toBeInTheDocument()
    expect(screen.getByRole('button', approve)).toBeEnabled()
  })

  it.each([
    ['the first line is after the last', '3', '2'],
    ['the last line is beyond the source', '1', '6'],
    ['a line field is empty', '', '2'],
  ])('blocks approval when %s', async (_, first, last) => {
    const { user } = renderReview()

    await user.clear(control('Q2', 'First line'))
    if (first) await user.type(control('Q2', 'First line'), first)
    await user.clear(control('Q2', 'Last line'))
    await user.type(control('Q2', 'Last line'), last)

    const reason =
      'Q2 needs source lines from 1 to 5, with the first not after the last.'
    expect(screen.getByText(reason)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('button', approve)).toBeDisabled()
  })

  it('allows approval once the set is complete', () => {
    renderReview()

    expect(screen.getByText('Ready to approve.')).toBeInTheDocument()
    expect(screen.getByRole('button', approve)).toBeEnabled()
  })

  it('lists the factors per goal and marks a goal without questions', () => {
    renderReview([drafts[1], drafts[2]])

    const coverage = screen.getByRole('list', { name: 'Goal coverage' })
    expect(
      within(coverage)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `G1${example.goals[0].text}No question yet`,
      `G2${example.goals[1].text}2 questions · Application, Self-evaluation`,
    ])
  })

  it('highlights the source lines of the question being edited', async () => {
    const { user } = renderReview()

    await user.click(control('Q1', 'Question'))

    expect(screen.getByText('Referenced lines 3–4')).toBeInTheDocument()
  })

  it('shows a rejected field under its control and focuses it', async () => {
    vi.mocked(approveQuestions).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'The range goes beyond the source.',
        'questions.1.lineEnd',
      ),
    )
    const { user } = renderReview()

    await user.click(screen.getByRole('button', approve))

    const lastLine = control('Q2', 'Last line')
    expect(lastLine).toHaveFocus()
    expect(lastLine).toHaveAttribute('aria-invalid', 'true')
    expect(lastLine).toHaveAccessibleDescription(
      'The range goes beyond the source.',
    )
    expect(control('Q1', 'Last line')).toHaveAttribute('aria-invalid', 'false')
  })

  it('shows a rejection of the whole set by the approval status', async () => {
    vi.mocked(approveQuestions).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'Every goal needs at least one question.',
        'questions',
      ),
    )
    const { user } = renderReview()

    await user.click(screen.getByRole('button', approve))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Every goal needs at least one question.',
    )
    expect(screen.getByRole('button', approve)).toHaveAccessibleDescription(
      /Every goal needs at least one question\./,
    )
  })

  it('locks the questions while approving', async () => {
    vi.mocked(approveQuestions).mockReturnValue(new Promise(() => {}))
    const { user } = renderReview()

    await user.click(screen.getByRole('button', approve))

    expect(control('Q1', 'Question')).toHaveAttribute('readonly')
    expect(control('Q1', 'First line')).toHaveAttribute('readonly')
    expect(control('Q1', 'Learning goal')).toBeDisabled()
    expect(control('Q1', 'Factor')).toBeDisabled()
    for (const name of ['Remove Q1', 'Add question', 'Back to setup']) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    expect(screen.getByText('Starting the interview…')).toBeInTheDocument()
  })

  it('shows a failed approval and approves on retry', async () => {
    vi.mocked(approveQuestions)
      .mockRejectedValueOnce(
        new ApiError(0, 'network_error', 'Cannot reach the server.'),
      )
      .mockResolvedValueOnce(started)
    const { user, onApproved } = renderReview()

    await user.click(screen.getByRole('button', approve))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(onApproved).toHaveBeenCalledWith(started)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('leads from an empty manual set to an approved one', async () => {
    vi.mocked(approveQuestions).mockResolvedValue(started)
    const { user, onApproved } = renderReview([], 'manual')

    expect(screen.getByText('Own questions needed')).toBeInTheDocument()
    expect(
      screen.getByText(/this assignment needs its own questions/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/not available yet/)).not.toBeInTheDocument()
    expect(
      screen.getByText('Add 3 more questions. G1 and G2 have no question yet.'),
    ).toBeInTheDocument()
    for (const prompt of ['Why 404?', 'What would you retry?', 'Why?']) {
      await user.click(screen.getByRole('button', { name: 'Add question' }))
      await user.keyboard(prompt)
    }
    await user.selectOptions(control('Q2', 'Factor'), 'Application')
    await user.selectOptions(control('Q3', 'Factor'), 'Self-evaluation')
    await user.click(screen.getByRole('button', approve))

    expect(approveQuestions).toHaveBeenCalledWith(assessment.id, 2, [
      {
        goalId: G1,
        factor: 'knowledge',
        prompt: 'Why 404?',
        lineStart: 1,
        lineEnd: 1,
      },
      {
        goalId: G2,
        factor: 'application',
        prompt: 'What would you retry?',
        lineStart: 1,
        lineEnd: 1,
      },
      {
        goalId: G1,
        factor: 'self_evaluation',
        prompt: 'Why?',
        lineStart: 1,
        lineEnd: 1,
      },
    ])
    await act(async () => {})
    expect(onApproved).toHaveBeenCalledWith(started)
  })

  it('goes back to the setup, but not while approving', async () => {
    vi.mocked(approveQuestions).mockReturnValue(new Promise(() => {}))
    const { user, onBack } = renderReview()
    const back = screen.getByRole('button', { name: 'Back to setup' })

    await user.click(back)
    expect(onBack).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', approve))
    expect(back).toBeDisabled()
  })
})
