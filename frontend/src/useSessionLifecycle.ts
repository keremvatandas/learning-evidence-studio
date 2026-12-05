import { useEffect, useRef, useState } from 'react'
import {
  ApiError,
  endSession,
  getAssessment,
  getExample,
  getSession,
  type Assessment,
  type AssessmentState,
  type Example,
} from './api'
import { readEntered, rememberEntered } from './enteredStorage'

/** 409s that mean the client's picture of the assessment is out of date. */
const CONFLICT_CODES = new Set([
  'stale_revision',
  'invalid_state',
  'assessment_exists',
])
const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'
const SESSION_RESET_NOTICE =
  'This session was reset elsewhere, so this page now shows the current one.'

interface Start {
  assessment: Assessment | null
  example: Example | null
}

async function loadStart(): Promise<Start> {
  const session = await getSession()
  if (session.assessment) {
    return {
      assessment: await getAssessment(session.assessment.id),
      example: null,
    }
  }
  return { assessment: null, example: await getExample() }
}

/**
 * The session lifecycle behind the views: loading what the server holds,
 * reloading it (in place or from scratch), taking over conflicts, counting
 * writes in flight and Start over. It owns the assessment, the example and
 * the state the person at the device has entered; the views own the rest.
 * `onReload` resets the views' own state when everything is loaded again.
 */
export function useSessionLifecycle(onReload: () => void) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  // The last attempt whose load settled; until `attempt` has, a load is running.
  const [settledAttempt, setSettledAttempt] = useState(-1)
  const [error, setError] = useState<unknown>(null)
  const [example, setExample] = useState<Example | null>(null)
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  // The state the person at the device has entered. A handoff shows while the
  // server's state differs, however the page got there (a transition, or an
  // in-place reload after a conflict); a fresh load enters what the browser
  // remembers for this assessment, or else what it finds.
  const [entered, setEntered] = useState<AssessmentState | null>(null)
  // Announced after a conflict made the app reload what the server holds.
  const [notice, setNotice] = useState('')
  // State-changing actions in flight; Start over waits for them.
  const [writes, setWrites] = useState(0)
  const [resetting, setResetting] = useState(false)
  const resettingRef = useRef(false)
  // Bumped whenever the app reloads; responses from before are ignored.
  const [generation, setGeneration] = useState(0)
  const generationRef = useRef(0)
  // Counts view transitions (see transition()).
  const transitionsRef = useRef(0)

  useEffect(() => {
    let active = true
    // An in-place reload leaves the views usable. A transition applied before
    // it settles is newer than its result, so the result is dropped.
    const transitions = transitionsRef.current
    // Settled even when dropped; a load superseded by a newer attempt is not.
    const applies = () => {
      if (!active) return false
      setSettledAttempt(attempt)
      return transitions === transitionsRef.current
    }
    loadStart().then(
      (start) => {
        if (!applies()) return
        setAssessment(start.assessment)
        setExample(start.example)
        // Only a load with nothing entered yet; refresh() keeps what was. It
        // enters what this device last entered, so a reload keeps a handoff.
        const remembered = start.assessment && readEntered(start.assessment.id)
        setEntered(
          (current) =>
            current ?? remembered ?? start.assessment?.state ?? 'setup',
        )
        setError(null) // an earlier load may have failed
        setStatus('ready')
      },
      (caught: unknown) => {
        if (!applies()) return
        setError(caught)
        // A screen already shown stays, with its unsaved input; the alert
        // offers to load again in place. Only an empty page shows the error.
        setStatus((current) => (current === 'ready' ? current : 'error'))
      },
    )
    return () => {
      active = false
    }
  }, [attempt])

  const assessmentId = assessment?.id
  useEffect(() => {
    if (assessmentId && entered) {
      rememberEntered({ id: assessmentId, state: entered })
    }
  }, [assessmentId, entered])

  function newGeneration() {
    generationRef.current += 1
    setGeneration(generationRef.current)
  }

  /**
   * Wrap a view transition, which applies a fresh server response: it does
   * nothing once the app has reloaded, and it outdates an in-place load that
   * is still under way. A fresh response also retires a conflict notice.
   */
  function transition<A extends unknown[]>(apply: (...args: A) => void) {
    const owner = generation
    return (...args: A) => {
      if (owner !== generationRef.current) return
      transitionsRef.current += 1
      setNotice('')
      apply(...args)
    }
  }

  function beginWrite() {
    setWrites((count) => count + 1)
    let ended = false
    return () => {
      if (ended) return
      ended = true
      setWrites((count) => count - 1)
    }
  }

  function reload() {
    newGeneration()
    setStatus('loading')
    setError(null)
    setNotice('')
    setAssessment(null)
    setExample(null)
    onReload()
    setEntered(null)
    setAttempt((count) => count + 1)
  }

  /**
   * Take over a failure only fresh server state resolves; nothing is resent.
   * A failure from an action started before the last reload needs nothing
   * more: that reload already brought the page up to date.
   */
  function handleConflict(caught: unknown): boolean {
    if (!(caught instanceof ApiError)) return false
    const sessionReset = caught.status === 403 && caught.code === 'csrf_failed'
    const conflict = caught.status === 409 && CONFLICT_CODES.has(caught.code)
    if (!sessionReset && !conflict) return false
    if (generation !== generationRef.current) return true
    if (sessionReset) {
      // Another tab reset the session: nothing of the old one may survive, so
      // reload everything (which also fetches the new token).
      reload()
      setNotice(SESSION_RESET_NOTICE) // after reload(), which clears it
    } else {
      refresh()
      setNotice(CONFLICT_NOTICE)
    }
    return true
  }

  /** Load again in place: views that still apply keep their unsaved input. */
  function refresh() {
    newGeneration()
    setAttempt((count) => count + 1)
  }

  async function runStartOver(onFailure: (error: unknown) => void) {
    resettingRef.current = true
    setResetting(true)
    try {
      await endSession()
      rememberEntered(null)
      reload() // even late: the data is gone
    } catch (caught) {
      if (!handleConflict(caught)) onFailure(caught)
    } finally {
      resettingRef.current = false
      setResetting(false)
    }
  }

  // While a load runs, the client may already hold the token of a session the
  // page does not show yet: a DELETE then would delete that session. The same
  // holds after an in-place load failed (`error` set while a screen shows)
  // until a load succeeds again.
  const loadPending = settledAttempt !== attempt
  const resetDisabled = resetting || writes > 0 || loadPending || error !== null

  /** Asks first, then deletes the session; a failure not taken over goes to `onFailure`. */
  function startOver(onFailure: (error: unknown) => void) {
    if (resettingRef.current || resetDisabled) return
    if (
      window.confirm(
        'Start over? This deletes the assessment, its answers and decisions from this device.',
      )
    ) {
      void runStartOver(onFailure)
    }
  }

  return {
    status,
    error,
    example,
    assessment,
    setAssessment,
    entered,
    enter: setEntered,
    notice,
    generation,
    loadPending,
    writing: writes > 0,
    beginWrite,
    handleConflict,
    transition,
    refresh,
    reload,
    resetDisabled,
    startOver,
  }
}
