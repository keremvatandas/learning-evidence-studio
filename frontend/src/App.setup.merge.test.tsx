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
  getDashboard,
  saveSetup,
  type Assessment,
} from './api'
import {
  ASSESSMENT_ID,
  drafts,
  example,
  makeAssessment,
  TEACHER,
} from './test/fixtures'
import { navigate } from './router'
import { freshSession, loadApplied, sessionIn } from './test/session'
import { editTitle, offline, offlineDrafts, review } from './test/setup'

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getSession: vi.fn(),
  getExample: vi.fn(),
  getAssessment: vi.fn(),
  createAssessment: vi.fn(),
  saveSetup: vi.fn(),
  draftQuestions: vi.fn(),
  getDashboard: vi.fn(),
}))

const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'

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
    await loadApplied()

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
    await loadApplied()

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
      theirs,
    )
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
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

    // Still at /assessments/new: only the server's answer is mocked.
    vi.mocked(getAssessment).mockResolvedValue(changed)
    await user.click(screen.getByRole('button', review))
    await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledOnce())
    await loadApplied()

    expect(saveSetup).not.toHaveBeenCalled()
    expect(draftQuestions).not.toHaveBeenCalled()
    expect(screen.getByText(CONFLICT_NOTICE)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Mine')
    expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
      theirs,
    )
    expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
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
      vi.mocked(getAssessment).mockResolvedValue(stored)
      await user.click(screen.getByRole('button', review))
      await vi.waitFor(() => expect(getAssessment).toHaveBeenCalledOnce())
      await loadApplied()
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
      expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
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
      expect(screen.queryByRole('group', { name: /saved\.$/ })).toBeNull()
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
        name: 'A different title is saved.',
      })
      expect(within(title).getByText('B')).toBeInTheDocument()
      // The attempts disagree on the file name too, so its base is unknown:
      // the form's b.py against the stored a.py is a choice, not a guess.
      const storedName = screen.getByRole('group', {
        name: 'A different file name is saved.',
      })
      expect(within(storedName).getByText('a.py')).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('C')
      expect(screen.getByRole('button', review)).toBeDisabled()
      expect(saveSetup).not.toHaveBeenCalled()

      for (const notice of screen.getAllByRole('group', {
        name: /saved\.$/,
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

    // Meanwhile another tab saved the setup; the retry loads it in place.
    sessionIn(makeAssessment({ revision: 2 }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited')
    await loadApplied()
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

describe('App when a replayed create on the new address conflicts', () => {
  it('opens a replayed create that another tab changed from the new address', async () => {
    const theirs = 'print(1)\n'
    const changed = makeAssessment({
      title: 'Mine',
      sourceText: theirs,
      revision: 2,
    })
    freshSession()
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(changed)
    vi.mocked(getAssessment).mockResolvedValue(changed)
    vi.mocked(draftQuestions).mockResolvedValue(offlineDrafts)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Mine')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')

    await user.click(screen.getByRole('button', review))

    await vi.waitFor(() =>
      expect(location.pathname).toBe(`/assessments/${ASSESSMENT_ID}`),
    )
    await vi.waitFor(() =>
      expect(getAssessment).toHaveBeenCalledWith(ASSESSMENT_ID),
    )
    await loadApplied()
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Mine')
    expect(screen.getByRole('textbox', { name: 'Source text' })).toHaveValue(
      theirs,
    )
    await user.click(screen.getByRole('button', review))
    expect(draftQuestions).toHaveBeenCalledWith(ASSESSMENT_ID, 2)
    expect(
      await screen.findByRole('heading', { level: 1, name: review.name }),
    ).toBeInTheDocument()
  })

  it('stays where the teacher went when a replayed create answers late', async () => {
    freshSession()
    let answer: (stored: Assessment) => void = () => {}
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(offline())
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    vi.mocked(getDashboard).mockResolvedValue({ teacher: TEACHER, items: [] })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Mine')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', review))

    await user.click(screen.getByRole('link', { name: 'Your assessments' }))
    await screen.findByRole('heading', { level: 1, name: 'Your assessments' })
    // Another tab changed it meanwhile, so the replay is a conflict.
    await act(async () =>
      answer(makeAssessment({ title: 'Theirs', revision: 2 })),
    )

    expect(location.pathname).toBe('/assessments')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Your assessments' }),
    ).toBeInTheDocument()
  })

  it('stays on the assessment opened while a replayed create was pending', async () => {
    const other = makeAssessment({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      title: 'Second',
    })
    freshSession()
    let answer: (stored: Assessment) => void = () => {}
    vi.mocked(createAssessment)
      .mockRejectedValueOnce(offline())
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    vi.mocked(getAssessment).mockImplementation(async (id) => {
      if (id !== other.id) throw new Error(`loaded ${id}`)
      return other
    })
    vi.mocked(saveSetup).mockReturnValue(new Promise(() => {}))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)
    await editTitle(user, 'Mine')
    await user.click(screen.getByRole('button', review))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', review))

    // The replay answers (changed elsewhere) before the new page is shown.
    await act(async () => {
      navigate(`/assessments/${other.id}`)
      answer(makeAssessment({ title: 'Theirs', revision: 2 }))
    })

    expect(await screen.findByDisplayValue('Second')).toBeInTheDocument()
    expect(location.pathname).toBe(`/assessments/${other.id}`)
    await editTitle(user, 'Second edited')
    await user.click(screen.getByRole('button', review))
    expect(vi.mocked(saveSetup).mock.calls[0][0]).toBe(other.id)
  })
})
