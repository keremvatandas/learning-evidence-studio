import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  saveSetup,
  type Assessment,
  type AssessmentInput,
  type Drafts,
} from '../../api'
import {
  ASSESSMENT_ID,
  drafts,
  example,
  makeAssessment,
} from '../../test/fixtures'
import { SetupView } from './SetupView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  saveSetup: vi.fn(),
}))

const offlineDrafts: Drafts = { mode: 'offline', questions: drafts }
const review = { name: 'Review question drafts' }

/** The assessment the server would store for `input`. */
function stored(
  input: AssessmentInput,
  overrides: Partial<Assessment> = {},
): Assessment {
  return makeAssessment({
    ...input,
    goals: input.goals.map((goal, index) => ({
      id: `goal-${index}`,
      position: index + 1,
      text: goal.text,
    })),
    ...overrides,
  })
}

function renderSetup(assessment: Assessment | null = null) {
  const onStored = vi.fn()
  const onDrafted = vi.fn()
  const user = userEvent.setup()
  render(
    <SetupView
      content={assessment ?? example}
      assessment={assessment}
      onStored={onStored}
      onDrafted={onDrafted}
    />,
  )
  return { user, onStored, onDrafted }
}

const field = (name: string) => screen.getByRole('textbox', { name })

beforeEach(() => {
  vi.resetAllMocks()
})

describe('SetupView', () => {
  it('fills the form from the example and numbers its source', () => {
    renderSetup()

    expect(field('Title')).toHaveValue('Reservation lookup')
    expect(field('Title')).toBeRequired()
    expect(field('Title')).toHaveAttribute('maxLength', '120')
    expect(field('File name')).toHaveValue('reservation.py')
    expect(field('Source text')).toHaveValue(example.sourceText)
    expect(field('G1')).toHaveValue(example.goals[0].text)
    expect(field('G2')).toHaveValue('Handle a temporary store failure.')
    expect(field('G2')).toHaveAttribute('maxLength', '250')
    expect(
      screen.getByRole('region', { name: 'reservation.py' }),
    ).toHaveTextContent('def get_reservation(key):')
  })

  it('creates the assessment from what is on screen', async () => {
    vi.mocked(createAssessment).mockImplementation(async (_id, input) =>
      stored(input),
    )
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user, onStored, onDrafted } = renderSetup()

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Loops')
    await user.clear(field('File name'))
    await user.type(field('File name'), 'loop.py')
    await user.clear(field('Source text'))
    await user.type(field('Source text'), 'print(1){Enter}print(2)')
    await user.clear(field('G1'))
    await user.type(field('G1'), 'Explain the loop.')
    const source = screen.getByRole('region', { name: 'loop.py' })
    expect(within(source).getAllByRole('listitem')).toHaveLength(2)
    await user.click(screen.getByRole('button', review))

    const input = {
      title: 'Loops',
      sourceFilename: 'loop.py',
      sourceText: 'print(1)\nprint(2)',
      goals: [{ text: 'Explain the loop.' }, example.goals[1]],
    }
    expect(createAssessment).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      input,
    )
    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 1)
    expect(onStored).toHaveBeenCalledWith(stored(input))
    expect(onDrafted).toHaveBeenCalledWith(
      { id: ASSESSMENT_ID, revision: 1 },
      offlineDrafts,
    )
  })

  it('edits the stored setup at its revision before drafting', async () => {
    const edited = stored({ ...example, title: 'Edited' }, { revision: 4 })
    vi.mocked(saveSetup).mockResolvedValue(edited)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user, onStored, onDrafted } = renderSetup(
      stored(example, { revision: 3 }),
    )

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Edited')
    await user.click(screen.getByRole('button', review))

    expect(createAssessment).not.toHaveBeenCalled()
    expect(saveSetup).toHaveBeenCalledWith(ASSESSMENT_ID, 3, {
      ...example,
      title: 'Edited',
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 4)
    expect(onStored).toHaveBeenCalledWith(edited)
    expect(onDrafted).toHaveBeenCalledWith(
      { id: ASSESSMENT_ID, revision: 4 },
      offlineDrafts,
    )
  })

  it('sends no setup request when nothing changed', async () => {
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user, onStored } = renderSetup(stored(example, { revision: 3 }))

    await user.click(screen.getByRole('button', review))

    expect(createAssessment).not.toHaveBeenCalled()
    expect(saveSetup).not.toHaveBeenCalled()
    expect(onStored).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 3)
  })

  it('edits a replayed create whose stored content differs', async () => {
    // A lost response: the server already stored the example under this id.
    vi.mocked(createAssessment).mockResolvedValue(makeAssessment())
    const edited = stored({ ...example, title: 'Mine' }, { revision: 2 })
    vi.mocked(saveSetup).mockResolvedValue(edited)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user } = renderSetup()

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenCalledWith(ASSESSMENT_ID, 1, {
      ...example,
      title: 'Mine',
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 2)
  })

  it('adds goals up to three and removes them down to one', async () => {
    const { user } = renderSetup()

    await user.click(screen.getByRole('button', { name: 'Add goal' }))
    expect(field('G3')).toHaveFocus()
    expect(field('G3')).toHaveValue('')
    expect(
      screen.queryByRole('button', { name: 'Add goal' }),
    ).not.toBeInTheDocument()
    await user.type(field('G3'), 'Third.')

    await user.click(screen.getByRole('button', { name: 'Remove G1' }))
    expect(field('G1')).toHaveValue('Handle a temporary store failure.')
    expect(field('G2')).toHaveValue('Third.')
    expect(field('G1')).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Remove G2' }))
    expect(field('G1')).toHaveFocus()
    expect(
      screen.queryByRole('textbox', { name: 'G2' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Remove/ }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add goal' })).toBeEnabled()
  })

  it('shows a rejected field under its control and focuses it', async () => {
    vi.mocked(saveSetup).mockRejectedValue(
      new ApiError(
        422,
        'validation_error',
        'Must not be blank.',
        'goals.1.text',
      ),
    )
    const { user } = renderSetup(makeAssessment())

    await user.clear(field('G2'))
    await user.type(field('G2'), ' ')
    await user.click(screen.getByRole('button', review))

    expect(field('G2')).toHaveFocus()
    expect(field('G2')).toHaveAttribute('aria-invalid', 'true')
    expect(field('G2')).toHaveAccessibleDescription('Must not be blank.')
    expect(field('G1')).toHaveAttribute('aria-invalid', 'false')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(draftQuestions).not.toHaveBeenCalled()
  })

  it('shows a rejection without a control of its own as an alert', async () => {
    vi.mocked(saveSetup).mockRejectedValue(
      new ApiError(422, 'validation_error', 'Too many goals.', 'goals'),
    )
    const { user } = renderSetup(makeAssessment())

    await user.type(field('Title'), '!')
    await user.click(screen.getByRole('button', review))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many goals.',
    )
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })

  it('locks the form while working and announces each step', async () => {
    let finishSave: (saved: Assessment) => void = () => {}
    vi.mocked(saveSetup).mockReturnValue(
      new Promise((resolve) => (finishSave = resolve)),
    )
    let finishDrafts: (drafts: Drafts) => void = () => {}
    vi.mocked(draftQuestions).mockReturnValue(
      new Promise((resolve) => (finishDrafts = resolve)),
    )
    const { user, onDrafted } = renderSetup(makeAssessment())

    await user.type(field('Title'), '!')
    await user.click(screen.getByRole('button', review))

    for (const name of ['Title', 'File name', 'Source text', 'G1', 'G2']) {
      expect(field(name)).toHaveAttribute('readonly')
    }
    for (const name of [review.name, 'Add goal', 'Remove G1']) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    expect(screen.getByRole('status')).toHaveTextContent('Saving the setup…')

    await act(async () => finishSave(makeAssessment({ revision: 2 })))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preparing question drafts…',
    )

    await act(async () => finishDrafts(offlineDrafts))
    expect(onDrafted).toHaveBeenCalled()
    expect(field('Title')).not.toHaveAttribute('readonly')
    expect(screen.getByRole('button', review)).toBeEnabled()
  })

  it('reuses the id when a failed create is retried', async () => {
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce(makeAssessment())
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user, onDrafted } = renderSetup()

    await user.click(screen.getByRole('button', review))
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(onDrafted).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const [[firstId], [secondId]] = vi.mocked(createAssessment).mock.calls
    expect(secondId).toBe(firstId)
  })
})
