import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { formatTime } from '../../labels'
import { ASSESSMENT_ID, makeReport } from '../../test/fixtures'
import { GoalCard } from './GoalCard'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  saveReview: vi.fn(),
}))

const [g1, g2] = makeReport().goals

function renderCard(goal = g2) {
  return render(
    <GoalCard
      assessmentId={ASSESSMENT_ID}
      sourceFilename="reservation.py"
      goal={goal}
      onReviewSaved={vi.fn()}
      onShowLines={vi.fn()}
    />,
  )
}

describe('GoalCard', () => {
  it('lists the factor coverage of the goal’s questions', () => {
    renderCard()

    const coverage = screen.getByRole('list', { name: 'Factor coverage' })
    expect(
      within(coverage)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Application · answered', 'Self-evaluation · skipped'])
  })

  it('labels a proposed change as not executed and marks skips', () => {
    renderCard()

    expect(
      screen.getByText('Proposed change · not executed'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Retry the lookup, then return 503.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Skipped by student')).toBeInTheDocument()
    expect(
      screen.getAllByText('Source: reservation.py,', { exact: false }),
    ).toHaveLength(2)
    expect(
      screen.getAllByRole('link', { name: 'Show line 2 in the source' }),
    ).toHaveLength(2)
    expect(
      screen.getByText(formatTime('2026-12-04T09:12:00Z'), { exact: false }),
    ).toBeInTheDocument()
  })

  it('renders student text literally, never as HTML', () => {
    const { container } = renderCard(g1)

    expect(
      screen.getByText(
        'The branch on line 3 returns <script>alert(1)</script>.',
      ),
    ).toBeInTheDocument()
    expect(container.querySelector('script')).toBeNull()
    expect(screen.getByText('Original answer')).toBeInTheDocument()
  })

  it('shows the saved decision with its time, note and citations', () => {
    renderCard()

    const decision = screen.getByRole('region', { name: 'Saved decision' })
    expect(decision).toHaveTextContent('Follow-up needed')
    expect(decision).toHaveTextContent(formatTime('2026-12-04T09:20:00Z'))
    expect(decision).toHaveTextContent('Ask which failure the test simulates.')
    expect(decision).toHaveTextContent('Cited evidence: Q3')
  })

  it('links each cited label to the evidence of its question', () => {
    renderCard()

    const decision = screen.getByRole('region', { name: 'Saved decision' })
    const cited = within(decision).getByRole('link', { name: 'Q3' })
    const target = document.getElementById(
      cited.getAttribute('href')?.replace(/^#/, '') ?? '',
    )
    expect(screen.getAllByRole('listitem')).toContain(target)
    expect(target).toHaveTextContent(g2.questions[1].prompt)
    expect(target).toHaveAttribute('tabindex', '-1')
    expect(
      within(decision).queryByRole('link', { name: 'Q2' }),
    ).not.toBeInTheDocument()
  })

  it('shows a pending goal as pending review', () => {
    renderCard(g1)

    expect(
      screen.getByRole('region', { name: 'Saved decision' }),
    ).toHaveTextContent('Pending review')
  })
})
