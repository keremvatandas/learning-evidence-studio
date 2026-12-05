import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  ApiError,
  createAssessment,
  draftQuestions,
  getAssessment,
  getSession,
  saveSetup,
  type Assessment,
} from './api'
import { ASSESSMENT_ID, drafts, example, makeAssessment } from './test/fixtures'
import { leaveBlocked } from './test/leave'
import { freshSession, sessionIn } from './test/session'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'
const review = { name: 'Review question drafts' }
const offline = () =>
  new ApiError(0, 'network_error', 'Cannot reach the server.')
const offlineDrafts = { mode: 'offline' as const, questions: drafts }

async function editTitle(user: ReturnType<typeof userEvent.setup>, to: string) {
  const title = await screen.findByRole('textbox', { name: 'Title' })
  await user.clear(title)
  await user.type(title, to)
}

beforeEach(() => {
  vi.resetAllMocks()
  // A create stores the id the form sent, as the mocked answers say.
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    ASSESSMENT_ID as ReturnType<typeof crypto.randomUUID>,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App while the teacher edits the setup', () => {
  it('keeps what was typed through a conflict reload and saves at the new revision', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce(makeAssessment({ title: 'Edited', revision: 3 }))
    vi.mocked(draftQuestions).mockResolvedValue({
      mode: 'offline',
      questions: drafts,
    })
    const user = userEvent.setup()
    render(<App />)
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.type(title, 'Edited')

    // Meanwhile another tab saved the setup.
    sessionIn(makeAssessment({ revision: 2 }))
    await user.click(screen.getByRole('button', review))
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
    await act(async () => {})

    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
      ...example,
      title: 'Edited',
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 3)
    expect(
      await screen.findByRole('heading', { level: 1, name: review.name }),
    ).toBeInTheDocument()
  })

  it('takes in what another tab changed after a conflict, keeping what was typed', async () => {
    const theirs = 'print(1)\n'
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce(
        makeAssessment({ title: 'Edited', sourceText: theirs, revision: 3 }),
      )
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Edited')

    // Meanwhile another tab saved a new source text.
    sessionIn(makeAssessment({ sourceText: theirs, revision: 2 }))
    await user.click(screen.getByRole('button', review))
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledTimes(2))
    await act(async () => {})

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
      theirs,
    )
    expect(screen.queryByRole('group', { name: /also changed/ })).toBeNull()
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
      ...example,
      title: 'Edited',
      sourceText: theirs,
    })
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 3)
  })

  it('takes a replayed create that another tab changed as a conflict', async () => {
    const theirs = 'print(1)\n'
    // The first create is stored, but its response is lost; another tab
    // then saves a new source text, so the replay answers with that.
    const changed = makeAssessment({
      title: 'Mine',
      sourceText: theirs,
      revision: 2,
    })
    freshSession()
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(changed)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Mine')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    sessionIn(changed)
    await user.click(screen.getByRole('button', review))
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledOnce())
    await act(async () => {})

    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).not.toHaveBeenCalled()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Mine')
    expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
      theirs,
    )
    expect(screen.queryByRole('group', { name: /also changed/ })).toBeNull()
    await user.click(screen.getByRole('button', review))

    // The form now matches what is stored: nothing to save, only drafts.
    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 2)
  })

  describe('when a lost create was changed elsewhere', () => {
    const theirs = 'print(1)\n'

    /** Sends the title "First", whose create is stored but not answered. */
    async function loseFirstCreate(stored: Assessment) {
      freshSession()
      vi.mocked(createAssessment)
        .mockRejectedValueOnce(offline())
        .mockResolvedValueOnce(stored)
      vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
      const user = userEvent.setup()
      render(<App />)
      await editTitle(user, 'First')
      await user.click(screen.getByRole('button', review))
      await screen.findByRole('alert')
      return user
    }

    async function retryAndReload(
      user: ReturnType<typeof userEvent.setup>,
      stored: Assessment,
    ) {
      sessionIn(stored)
      await user.click(screen.getByRole('button', review))
      await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledOnce())
      await act(async () => {})
    }

    it('keeps the title typed since, against the stored attempt', async () => {
      const stored = makeAssessment({
        title: 'First',
        sourceText: theirs,
        revision: 2,
      })
      const user = await loseFirstCreate(stored)
      await editTitle(user, example.title)

      await retryAndReload(user, stored)

      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(
        example.title,
      )
      expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
        theirs,
      )
      expect(screen.queryByRole('group', { name: /also changed/ })).toBeNull()
      await user.click(screen.getByRole('button', review))
      expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
        ...example,
        sourceText: theirs,
      })
    })

    it('takes the title another tab set since', async () => {
      // Another tab set the title back to the example's.
      const stored = makeAssessment({ revision: 2 })
      const user = await loseFirstCreate(stored)

      await retryAndReload(user, stored)

      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(
        example.title,
      )
      expect(screen.queryByRole('group', { name: /also changed/ })).toBeNull()
      expect(saveSetup).not.toHaveBeenCalled()
    })

    it('asks where the lost attempts disagree', async () => {
      // (A, a.py) is stored and (B, b.py) answered with it, both lost; then
      // another tab sets the title to B. Which attempt was stored is unknown.
      const stored = makeAssessment({
        title: 'B',
        sourceFilename: 'a.py',
        revision: 2,
      })
      freshSession()
      vi.mocked(createAssessment)
        .mockRejectedValueOnce(offline())
        .mockRejectedValueOnce(offline())
        .mockResolvedValueOnce(stored)
      vi.mocked(saveSetup).mockResolvedValue(
        makeAssessment({ title: 'C', sourceFilename: 'b.py', revision: 3 }),
      )
      vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
      const user = userEvent.setup()
      render(<App />)
      const filename = await screen.findByRole('textbox', { name: 'File name' })
      for (const [title, file] of [
        ['A', 'a.py'],
        ['B', 'b.py'],
      ]) {
        await editTitle(user, title)
        await user.clear(filename)
        await user.type(filename, file)
        await user.click(screen.getByRole('button', review))
        await screen.findByRole('alert')
      }
      await editTitle(user, 'C')

      await retryAndReload(user, stored)

      const title = screen.getByRole('group', {
        name: 'Title was also changed in another tab or window.',
      })
      expect(within(title).getByText('B')).toBeInTheDocument()
      // The attempts disagree on the file name too, so its base is unknown:
      // the form's b.py against the stored a.py is a choice, not a guess.
      const storedName = screen.getByRole('group', {
        name: 'File name was also changed in another tab or window.',
      })
      expect(within(storedName).getByText('a.py')).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('C')
      expect(screen.getByRole('button', review)).toBeDisabled()
      expect(saveSetup).not.toHaveBeenCalled()

      for (const notice of screen.getAllByRole('group', {
        name: /also changed/,
      })) {
        await user.click(
          within(notice).getByRole('button', { name: 'Keep mine' }),
        )
      }
      await user.click(screen.getByRole('button', review))

      expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
        ...example,
        title: 'C',
        sourceFilename: 'b.py',
      })
    })
  })

  it('goes back from the drafts to the stored setup and edits it', async () => {
    sessionIn(makeAssessment())
    vi.mocked(draftQuestions)
      .mockResolvedValueOnce({ mode: 'offline', questions: drafts })
      .mockResolvedValueOnce({ mode: 'manual', questions: [] })
    vi.mocked(saveSetup).mockResolvedValue(
      makeAssessment({ title: 'My own lesson', revision: 2 }),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', review))
    await user.click(
      await screen.findByRole('button', { name: 'Back to setup' }),
    )

    const title = screen.getByRole('textbox', { name: 'Title' })
    expect(title).toHaveValue('Reservation lookup')
    await user.clear(title)
    await user.type(title, 'My own lesson')
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenCalledWith(ASSESSMENT_ID, 1, {
      ...example,
      title: 'My own lesson',
    })
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2)
    expect(
      await screen.findByText(/this assignment needs its own questions/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Approve and start interview' }),
    ).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Back to setup' }))
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(
      'My own lesson',
    )
  })

  it('keeps what was typed when the reload after a conflict fails', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockResolvedValueOnce(makeAssessment({ title: 'Edited', revision: 3 }))
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Edited')

    vi.mocked(getSession).mockRejectedValueOnce(offline())
    await user.click(screen.getByRole('button', review))

    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('button', { name: 'Start over' })).toBeDisabled()

    // Meanwhile another tab saved the setup; the retry loads it in place.
    sessionIn(makeAssessment({ revision: 2 }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled()
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, {
      ...example,
      title: 'Edited',
    })
  })
})

describe('App when a setup save answers after the page was reloaded', () => {
  it('keeps what the reload loaded', async () => {
    sessionIn(makeAssessment())
    let finishSave: (saved: Assessment) => void = () => {}
    vi.mocked(saveSetup)
      .mockRejectedValueOnce(
        new ApiError(409, 'stale_revision', 'The assessment has changed.'),
      )
      .mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)))
      .mockResolvedValue(makeAssessment({ title: 'Edited', revision: 6 }))
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Edited')
    // The conflict's reload fails, so the shell offers to load again.
    vi.mocked(getSession).mockRejectedValueOnce(offline())
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    // A second save is held while the shell loads again (a new generation).
    await user.click(screen.getByRole('button', review))
    sessionIn(makeAssessment({ title: 'Reloaded', revision: 5 }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    await act(async () =>
      finishSave(makeAssessment({ title: 'Edited', revision: 3 })),
    )

    // Neither the late save nor its drafts were applied.
    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up an assessment' }),
    ).toBeInTheDocument()
    // The reload changed the title this tab changed too.
    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', review))
    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 5, {
      ...example,
      title: 'Edited',
    })
  })
})

describe('App when drafting fails after the setup was stored', () => {
  it('retries only the drafts, at the stored revision', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup).mockResolvedValue(
      makeAssessment({ title: 'B', revision: 2 }),
    )
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'B')

    await user.click(screen.getByRole('button', review))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(leaveBlocked()).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(saveSetup).toHaveBeenCalledOnce()
    expect(draftQuestions).toHaveBeenCalledTimes(2)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2)
    expect(
      await screen.findByRole('heading', { level: 1, name: review.name }),
    ).toBeInTheDocument()
  })

  it('saves the old values again once they differ from what is stored', async () => {
    sessionIn(makeAssessment())
    vi.mocked(saveSetup)
      .mockResolvedValueOnce(makeAssessment({ title: 'B', revision: 2 }))
      .mockResolvedValueOnce(makeAssessment({ revision: 3 }))
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'B')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    await editTitle(user, example.title)
    expect(leaveBlocked()).toBe(true)
    await user.click(screen.getByRole('button', review))

    expect(saveSetup).toHaveBeenLastCalledWith(ASSESSMENT_ID, 2, example)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 3)
  })

  it('does not create again when the first drafts request fails', async () => {
    freshSession()
    vi.mocked(createAssessment).mockResolvedValue(makeAssessment())
    vi.mocked(draftQuestions)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', review))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach')
    expect(leaveBlocked()).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(createAssessment).toHaveBeenCalledOnce()
    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).toHaveBeenCalledTimes(2)
    expect(draftQuestions).toHaveBeenLastCalledWith(ASSESSMENT_ID, 1)
  })
})
