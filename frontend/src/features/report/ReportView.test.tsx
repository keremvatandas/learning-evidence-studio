import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getReport, saveReview } from '../../api'
import { ASSESSMENT_ID, makeReport } from '../../test/fixtures'
import { ActionHostContext } from '../../useAction'
import { ReportView } from './ReportView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  getReport: vi.fn(),
  saveReview: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getReport).mockResolvedValue(makeReport())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReportView', () => {
  it('loads the report for the assessment and shows one card per goal', async () => {
    render(<ReportView assessmentId={ASSESSMENT_ID} />)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence report' }),
    ).toHaveFocus()
    // The cards come with the report, which loads after the heading shows.
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'G1 Explain how a missing reservation is handled.',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'G2 Handle a temporary store failure.',
      }),
    ).toBeInTheDocument()
    expect(getReport).toHaveBeenCalledWith(ASSESSMENT_ID)
    // What the teacher does here, now that the device is back.
    expect(screen.getByText(/For each goal/)).toHaveTextContent(
      'For each goal, choose a decision and tick the answers it rests on.',
    )
  })

  it('summarises every goal decision as text', async () => {
    render(<ReportView assessmentId={ASSESSMENT_ID} />)

    const summary = await screen.findByRole('list', {
      name: 'Teacher decisions',
    })
    expect(
      within(summary)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('Pending review'),
      expect.stringContaining('Follow-up needed'),
    ])
  })

  it('keeps the saved decision when saving a new one fails', async () => {
    vi.mocked(saveReview).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'A sufficient decision must cite an answered question.',
        'citedQuestionIds',
      ),
    )
    const user = userEvent.setup()
    render(<ReportView assessmentId={ASSESSMENT_ID} />)
    const card = await screen.findByRole('article', {
      name: 'G2 Handle a temporary store failure.',
    })

    await user.click(
      within(card).getByRole('radio', { name: 'Sufficient evidence' }),
    )
    await user.click(within(card).getByRole('checkbox', { name: /Q3/ }))
    await user.click(
      within(card).getByRole('button', { name: 'Save decision' }),
    )

    expect(await within(card).findByRole('alert')).toHaveTextContent(
      'A sufficient decision must cite an answered question.',
    )
    expect(
      within(card).getByRole('region', { name: 'Saved decision' }),
    ).toHaveTextContent('Follow-up needed')
  })

  it('updates the card once a decision is saved', async () => {
    vi.mocked(saveReview).mockResolvedValue({
      goalId: makeReport().goals[0].id,
      decision: 'sufficient',
      note: '',
      citedQuestionIds: [makeReport().goals[0].questions[0].id],
      decidedAt: '2026-12-04T10:00:00Z',
    })
    const user = userEvent.setup()
    render(<ReportView assessmentId={ASSESSMENT_ID} />)
    const card = await screen.findByRole('article', {
      name: 'G1 Explain how a missing reservation is handled.',
    })

    await user.click(
      within(card).getByRole('radio', { name: 'Sufficient evidence' }),
    )
    await user.click(within(card).getByRole('checkbox', { name: /Q1/ }))
    await user.click(
      within(card).getByRole('button', { name: 'Save decision' }),
    )

    const saved = within(card).getByRole('region', { name: 'Saved decision' })
    expect(await within(saved).findByText('Sufficient evidence')).toBeVisible()
    expect(saved).toHaveTextContent('Cited evidence: Q1')
  })

  it('highlights the lines of the evidence the teacher follows to the source', async () => {
    const user = userEvent.setup()
    render(<ReportView assessmentId={ASSESSMENT_ID} />)
    const card = await screen.findByRole('article', {
      name: 'G1 Explain how a missing reservation is handled.',
    })
    expect(screen.queryByText(/^Referenced/)).not.toBeInTheDocument()

    const link = within(card).getByRole('link', {
      name: 'Show lines 3–4 in the source',
    })
    expect(link).toHaveTextContent(/^lines 3–4$/)
    await user.click(link)

    const panel = document.getElementById(
      link.getAttribute('href')?.replace(/^#/, '') ?? '',
    )
    expect(panel).toContainElement(screen.getByText('Referenced lines 3–4'))
    expect(panel).toContainElement(
      screen.getByRole('region', { name: 'reservation.py' }),
    )
  })

  it('prints with the secondary print button and cites P-MFA', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<ReportView assessmentId={ASSESSMENT_ID} />)

    await user.click(
      await screen.findByRole('button', { name: 'Print report / PDF' }),
    )

    expect(print).toHaveBeenCalledOnce()
    expect(
      screen.getByRole('link', { name: 'Hämäläinen & Leiviskä, 2025' }),
    ).toHaveAttribute('href', 'https://aclanthology.org/2025.iwclul-1.1/')
    expect(
      screen.getByText(/Assessment factors follow the P-MFA model/),
    ).toHaveTextContent(
      'Assessment factors follow the P-MFA model (Hämäläinen & Leiviskä, 2025).',
    )
  })

  it('does not print while a decision is saving', async () => {
    render(
      <ActionHostContext
        value={{
          beginWrite: () => () => {},
          handleConflict: () => false,
          writing: true,
        }}
      >
        <ReportView assessmentId={ASSESSMENT_ID} />
      </ActionHostContext>,
    )

    expect(
      await screen.findByRole('button', { name: 'Print report / PDF' }),
    ).toBeDisabled()
  })

  it('offers a retry when the report cannot be loaded', async () => {
    vi.mocked(getReport)
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce(makeReport())
    const user = userEvent.setup()
    render(<ReportView assessmentId={ASSESSMENT_ID} />)

    await user.click(await screen.findByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('list', { name: 'Teacher decisions' }),
    ).toBeInTheDocument()
    expect(getReport).toHaveBeenCalledTimes(2)
  })
})
