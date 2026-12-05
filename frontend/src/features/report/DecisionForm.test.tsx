import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, saveReview } from '../../api'
import { ASSESSMENT_ID, G1, G2, makeReport, Q1, Q3 } from '../../test/fixtures'
import { leaveBlocked } from '../../test/leave'
import { DecisionForm } from './DecisionForm'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  saveReview: vi.fn(),
}))

const [g1, g2] = makeReport().goals

function renderForm(goal = g1) {
  const onSaved = vi.fn()
  render(
    <DecisionForm assessmentId={ASSESSMENT_ID} goal={goal} onSaved={onSaved} />,
  )
  return { onSaved, user: userEvent.setup() }
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('DecisionForm', () => {
  it('starts from the saved decision', () => {
    renderForm(g2)

    expect(
      screen.getByRole('radio', { name: 'Follow-up needed' }),
    ).toBeChecked()
    expect(screen.getByRole('textbox', { name: 'Teacher note' })).toHaveValue(
      'Ask which failure the test simulates.',
    )
    expect(screen.getByRole('checkbox', { name: /Q3/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Q2/ })).not.toBeChecked()
  })

  it('saves the decision, note and cited questions', async () => {
    const saved = {
      goalId: G1,
      decision: 'sufficient' as const,
      note: 'Clear.',
      citedQuestionIds: [Q1],
      decidedAt: '2026-12-04T10:00:00Z',
    }
    vi.mocked(saveReview).mockResolvedValue(saved)
    const { user, onSaved } = renderForm()

    await user.click(screen.getByRole('radio', { name: 'Sufficient evidence' }))
    await user.type(
      screen.getByRole('textbox', { name: 'Teacher note' }),
      'Clear.',
    )
    await user.click(
      screen.getByRole('checkbox', { name: 'Q1 · Knowledge · answered' }),
    )
    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    expect(saveReview).toHaveBeenCalledWith(ASSESSMENT_ID, G1, {
      decision: 'sufficient',
      note: 'Clear.',
      citedQuestionIds: [Q1],
    })
    expect(onSaved).toHaveBeenCalledWith(saved)
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Decision saved.',
    )
  })

  it('locks the decision, note and citations while saving', async () => {
    vi.mocked(saveReview).mockReturnValue(new Promise(() => {}))
    const { user } = renderForm(g2)

    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    for (const name of ['Sufficient evidence', 'Follow-up needed']) {
      expect(screen.getByRole('radio', { name })).toBeDisabled()
    }
    for (const checkbox of screen.getAllByRole('checkbox')) {
      expect(checkbox).toBeDisabled()
    }
    const note = screen.getByRole('textbox', { name: 'Teacher note' })
    expect(note).toHaveAttribute('readonly')
    await user.type(note, ' More.')
    expect(note).toHaveValue('Ask which failure the test simulates.')
  })

  it('clears "Decision saved." on the next edit of any control', async () => {
    vi.mocked(saveReview).mockImplementation((_assessmentId, goalId, input) =>
      Promise.resolve({ goalId, ...input, decidedAt: '2026-12-04T10:00:00Z' }),
    )
    const { user } = renderForm(g2)
    const save = () =>
      user.click(screen.getByRole('button', { name: 'Save decision' }))
    const edits = [
      () =>
        user.click(screen.getByRole('radio', { name: 'Sufficient evidence' })),
      () =>
        user.type(screen.getByRole('textbox', { name: 'Teacher note' }), '!'),
      () => user.click(screen.getByRole('checkbox', { name: /Q2/ })),
    ]

    for (const edit of edits) {
      await save()
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Decision saved.',
      )
      await edit()
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    }
  })

  it('asks before leaving only while the form differs from the saved review', async () => {
    const saved = {
      goalId: G2,
      decision: 'sufficient' as const,
      note: 'Ask which failure the test simulates.',
      citedQuestionIds: [Q3],
      decidedAt: '2026-12-04T10:00:00Z',
    }
    vi.mocked(saveReview).mockResolvedValue(saved)
    const user = userEvent.setup()
    const form = (goal = g2) => (
      <DecisionForm
        assessmentId={ASSESSMENT_ID}
        goal={goal}
        onSaved={vi.fn()}
      />
    )
    const { rerender } = render(form())
    expect(leaveBlocked()).toBe(false)

    const note = screen.getByRole('textbox', { name: 'Teacher note' })
    await user.type(note, '!')
    expect(leaveBlocked()).toBe(true)
    await user.type(note, '{Backspace}')
    expect(leaveBlocked()).toBe(false)
    await user.click(screen.getByRole('checkbox', { name: /Q2/ }))
    expect(leaveBlocked()).toBe(true)
    await user.click(screen.getByRole('checkbox', { name: /Q2/ }))
    expect(leaveBlocked()).toBe(false)

    await user.click(screen.getByRole('radio', { name: 'Sufficient evidence' }))
    expect(leaveBlocked()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Save decision' }))
    await screen.findByText('Decision saved.')
    // The report passes the saved review back down.
    rerender(form({ ...g2, review: saved }))
    expect(leaveBlocked()).toBe(false)
  })

  it('asks for a decision before saving', async () => {
    const { user } = renderForm()

    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    expect(saveReview).not.toHaveBeenCalled()
    expect(
      screen.getByRole('radiogroup', { name: 'Decision' }),
    ).toHaveAccessibleDescription('Choose a decision.')
  })

  it('shows a server field error next to its control', async () => {
    vi.mocked(saveReview).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'A follow-up decision needs a note.',
        'note',
      ),
    )
    const { user, onSaved } = renderForm(g2)

    await user.clear(screen.getByRole('textbox', { name: 'Teacher note' }))
    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    const note = screen.getByRole('textbox', { name: 'Teacher note' })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A follow-up decision needs a note.',
    )
    expect(note).toHaveAccessibleDescription(
      'A follow-up decision needs a note.',
    )
    expect(note).toHaveAttribute('aria-invalid', 'true')
    expect(onSaved).not.toHaveBeenCalled()
    expect(saveReview).toHaveBeenCalledWith(ASSESSMENT_ID, G2, {
      decision: 'follow_up',
      note: '',
      citedQuestionIds: [Q3],
    })
  })

  it('maps an error on the citations to the citation group', async () => {
    vi.mocked(saveReview).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'A sufficient decision must cite an answered question.',
        'citedQuestionIds',
      ),
    )
    const { user } = renderForm()

    await user.click(screen.getByRole('radio', { name: 'Sufficient evidence' }))
    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    expect(
      await screen.findByRole('group', { name: 'Cite answers as evidence' }),
    ).toHaveAccessibleDescription(
      'A sufficient decision must cite an answered question.',
    )
  })

  it('reports other failures without a field', async () => {
    vi.mocked(saveReview).mockRejectedValue(
      new ApiError(0, 'network_error', 'Cannot reach the server.'),
    )
    const { user } = renderForm(g2)

    await user.click(screen.getByRole('button', { name: 'Save decision' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot reach the server.',
    )
  })
})
