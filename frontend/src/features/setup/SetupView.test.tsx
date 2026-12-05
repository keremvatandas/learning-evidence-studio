import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  type Drafts,
} from '../../api'
import { drafts, example, makeAssessment } from '../../test/fixtures'
import { SetupView } from './SetupView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
}))

const offlineDrafts: Drafts = { mode: 'offline', questions: drafts }

beforeEach(() => {
  vi.resetAllMocks()
})

describe('SetupView', () => {
  it('shows the example read-only: title, learning goals and source', () => {
    render(
      <SetupView content={example} assessment={null} onDrafted={vi.fn()} />,
    )

    expect(screen.getByText('Reservation lookup')).toBeInTheDocument()
    const goals = screen.getByRole('list', { name: 'Learning goals' })
    expect(within(goals).getAllByRole('listitem')[1]).toHaveTextContent(
      'G2Handle a temporary store failure.',
    )
    expect(
      screen.getByRole('region', { name: 'reservation.py' }),
    ).toHaveTextContent('def get_reservation(key):')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('creates the assessment, drafts questions and hands both on', async () => {
    const created = makeAssessment()
    vi.mocked(createAssessment).mockResolvedValue(created)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const onDrafted = vi.fn()
    const user = userEvent.setup()
    render(
      <SetupView content={example} assessment={null} onDrafted={onDrafted} />,
    )

    await user.click(
      screen.getByRole('button', { name: 'Review question drafts' }),
    )

    expect(createAssessment).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      example,
    )
    expect(draftQuestions).toHaveBeenCalledWith(created.id, created.revision)
    expect(onDrafted).toHaveBeenCalledWith(created, offlineDrafts)
  })

  it('disables the action while working and reuses the id on retry', async () => {
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce(makeAssessment())
    let finishDrafts: (drafts: Drafts) => void = () => {}
    vi.mocked(draftQuestions).mockReturnValue(
      new Promise((resolve) => (finishDrafts = resolve)),
    )
    const user = userEvent.setup()
    render(
      <SetupView content={example} assessment={null} onDrafted={vi.fn()} />,
    )
    const action = screen.getByRole('button', {
      name: 'Review question drafts',
    })

    await user.click(action)
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(action).toBeDisabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const [[firstId], [secondId]] = vi.mocked(createAssessment).mock.calls
    expect(secondId).toBe(firstId)
    finishDrafts(offlineDrafts)
  })

  it('skips creation when the assessment already exists', async () => {
    const stored = makeAssessment({ revision: 3 })
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(
      <SetupView content={stored} assessment={stored} onDrafted={vi.fn()} />,
    )

    await user.click(
      screen.getByRole('button', { name: 'Review question drafts' }),
    )

    expect(createAssessment).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledWith(stored.id, 3)
  })
})
