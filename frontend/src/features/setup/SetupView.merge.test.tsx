import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  saveSetup,
  type Assessment,
} from '../../api'
import { ASSESSMENT_ID, example, makeAssessment } from '../../test/fixtures'
import {
  field,
  offlineDrafts,
  renderSetup,
  review,
  stored,
} from '../../test/setup'
import { SetupView } from './SetupView'

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  createAssessment: vi.fn(),
  draftQuestions: vi.fn(),
  saveSetup: vi.fn(),
}))

/** Feeds each stored result back in, like the app shell does. */
function renderInShell() {
  const onDrafted = vi.fn()
  function Shell() {
    const [assessment, setAssessment] = useState<Assessment | null>(null)
    return (
      <SetupView
        content={example}
        assessment={assessment}
        onStored={setAssessment}
        onDrafted={onDrafted}
      />
    )
  }
  render(<Shell />)
  return { user: userEvent.setup(), onDrafted }
}

const notice = (name: string) => screen.getByRole('group', { name })

beforeEach(() => {
  vi.resetAllMocks()
})

describe('SetupView', () => {
  it('edits a replayed create whose stored content differs', async () => {
    // A lost response: the server stored the example this form sent first.
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce(makeAssessment())
    const edited = stored({ ...example, title: 'Mine' }, { revision: 2 })
    vi.mocked(saveSetup).mockResolvedValue(edited)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user } = renderSetup()
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenCalledWith(ASSESSMENT_ID, 1, {
      ...example,
      title: 'Mine',
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 2)
  })
})

describe('SetupView when the stored setup changed elsewhere', () => {
  it.each([
    ['Use the saved version', 'Theirs'],
    ['Keep mine', 'Mine'],
  ])('asks which title to keep: %s', async (choice, kept) => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    storeElsewhere(stored({ ...example, title: 'Theirs' }, { revision: 2 }))

    const title = notice('A different title is saved.')
    // The submit button is disabled now; the choice is where focus goes.
    expect(title).toHaveFocus()
    expect(within(title).getByText('Theirs')).toBeInTheDocument()
    expect(field('Title')).toHaveValue('Mine')
    const status = 'Choose which version to keep: Title.'
    expect(screen.getByRole('status')).toHaveTextContent(status)
    expect(screen.getByRole('button', review)).toBeDisabled()
    expect(screen.getByRole('button', review)).toHaveAccessibleDescription(
      status,
    )

    await user.click(within(title).getByRole('button', { name: choice }))

    expect(field('Title')).toHaveValue(kept)
    expect(field('Title')).toHaveFocus()
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(screen.getByRole('button', review)).toBeEnabled()
  })

  it('names every field that needs a choice', async () => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.type(field('Title'), '!')
    await user.type(field('Source text'), '!')
    storeElsewhere(
      stored(
        { ...example, title: 'Theirs', sourceText: 'print(1)\n' },
        { revision: 2 },
      ),
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      'Choose which version to keep: Title and Source text.',
    )
    expect(notice('A different source text is saved.')).toBeInTheDocument()
    expect(notice('A different title is saved.')).toHaveFocus()

    // Settling one choice returns to its field, not to the next notice.
    await user.click(
      within(notice('A different title is saved.')).getByRole('button', {
        name: 'Keep mine',
      }),
    )
    expect(field('Title')).toHaveFocus()
  })

  it('moves focus to the notice again when a later merge still needs a choice', async () => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    storeElsewhere(stored({ ...example, title: 'Theirs' }, { revision: 2 }))
    await user.click(field('Title'))
    storeElsewhere(stored({ ...example, title: 'Newer' }, { revision: 3 }))

    const title = notice('A different title is saved.')
    expect(within(title).getByText('Newer')).toBeInTheDocument()
    expect(title).toHaveFocus()
  })

  it('keeps focus in a field typed in while a choice is open', async () => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.type(field('Title'), '!')
    storeElsewhere(stored({ ...example, title: 'Theirs' }, { revision: 2 }))
    await user.type(field('Source text'), '!')

    expect(field('Source text')).toHaveFocus()
    expect(field('Source text')).toHaveValue(`${example.sourceText}!`)
  })

  it('leaves focus where it is after a merge with nothing to choose', async () => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.type(field('Title'), '!')
    storeElsewhere(
      stored({ ...example, sourceText: 'print(1)\n' }, { revision: 2 }),
    )

    expect(field('Source text')).toHaveValue('print(1)\n')
    expect(field('Title')).toHaveFocus()
  })

  it.each([
    ['Use the saved version', [example.goals[0].text, 'Theirs', 'Third']],
    ['Keep mine', ['Mine', example.goals[1].text]],
  ])('asks which goals to keep, as one: %s', async (choice, kept) => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.clear(field('G1'))
    await user.type(field('G1'), 'Mine')
    const theirs = [example.goals[0], { text: 'Theirs' }, { text: 'Third' }]
    storeElsewhere(stored({ ...example, goals: theirs }, { revision: 2 }))

    const goals = notice('Different learning goals are saved.')
    expect(within(goals).getByText(/G3 · Third/)).toBeInTheDocument()
    expect(field('G1')).toHaveValue('Mine')
    expect(field('G2')).toHaveValue(example.goals[1].text)
    expect(screen.getByRole('button', review)).toBeDisabled()

    await user.click(within(goals).getByRole('button', { name: choice }))

    const shown = screen.getAllByRole<HTMLTextAreaElement>('textbox', {
      name: /^G\d$/,
    })
    expect(shown.map((goal) => goal.value)).toEqual(kept)
    expect(field('G1')).toHaveFocus()
    expect(screen.getByRole('button', review)).toBeEnabled()
  })

  it('drops an open choice once the store holds what was typed', async () => {
    const { user, storeElsewhere } = renderSetup(stored(example))

    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    storeElsewhere(stored({ ...example, title: 'Theirs' }, { revision: 2 }))
    expect(notice('A different title is saved.')).toBeInTheDocument()
    // The other tab then saves the title this tab typed.
    storeElsewhere(stored({ ...example, title: 'Mine' }, { revision: 3 }))

    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
    expect(screen.queryByText('Theirs')).toBeNull()
    expect(field('Title')).toHaveValue('Mine')
    expect(screen.getByRole('button', review)).toBeEnabled()
  })

  it('merges against its first values when another tab created it', async () => {
    vi.mocked(createAssessment).mockRejectedValue(
      new ApiError(409, 'assessment_exists', 'Already exists.'),
    )
    const { user, storeElsewhere } = renderSetup()
    await user.clear(field('Title'))
    await user.type(field('Title'), 'Mine')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')
    const [[sentId]] = vi.mocked(createAssessment).mock.calls

    // Another tab's assessment, under an id this form did not send.
    const theirs = stored({ ...example, sourceText: 'print(1)\n' })
    expect(theirs.id).not.toBe(sentId)
    storeElsewhere(theirs)

    expect(field('Title')).toHaveValue('Mine')
    expect(field('Source text')).toHaveValue('print(1)\n')
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
  })

  it('ignores a stored setup older than the one it took in', async () => {
    const { user, storeElsewhere } = renderSetup(
      stored(example, { revision: 3 }),
    )

    await user.type(field('Title'), '!')
    storeElsewhere(stored({ ...example, title: 'Older' }, { revision: 2 }))

    expect(field('Title')).toHaveValue(`${example.title}!`)
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
  })

  it('raises no notice for its own saves, even a replayed create', async () => {
    // The first create is stored, but its response is lost.
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(new ApiError(0, 'network_error', 'Offline.'))
      .mockResolvedValueOnce(makeAssessment({ title: 'First' }))
    let finishSave: (saved: Assessment) => void = () => {}
    vi.mocked(saveSetup)
      .mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)))
      .mockImplementation(async (_id, revision, input) =>
        stored(input, { revision: revision + 1 }),
      )
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const { user } = renderInShell()

    await user.clear(field('Title'))
    await user.type(field('Title'), 'First')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')
    await user.clear(field('Title'))
    await user.type(field('Title'), 'Second')
    await user.click(screen.getByRole('button', review))
    // The replayed create is in; its edit is still on its way.
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
    await act(async () =>
      finishSave(stored({ ...example, title: 'Second' }, { revision: 2 })),
    )
    await user.type(field('Title'), '!')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenNthCalledWith(1, ASSESSMENT_ID, 1, {
      ...example,
      title: 'Second',
    })
    expect(saveSetup).toHaveBeenNthCalledWith(2, ASSESSMENT_ID, 2, {
      ...example,
      title: 'Second!',
    })
    expect(field('Title')).toHaveValue('Second!')
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
    expect(screen.getByRole('button', review)).toBeEnabled()
  })
})
