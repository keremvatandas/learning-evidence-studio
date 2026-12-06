import { useEffect, useRef, useState } from 'react'
import {
  ApiError,
  getAssessment,
  getExample,
  getSession,
  type Assessment,
  type AssessmentState,
  type Example,
} from './api'
import { readEntered, rememberEntered } from './enteredStorage'
import { navigate } from './router'

/** 409s that mean the client's picture of the assessment is out of date. */
const CONFLICT_CODES = new Set(['stale_revision', 'invalid_state'])
const CONFLICT_NOTICE =
  'The assessment changed elsewhere, so this page now shows its current state.'
const SESSION_CHANGED_NOTICE =
  'You signed in or out in another tab, so this page now shows the current session.'
const NOT_FOUND_MESSAGE =
  'This assessment does not exist, or it belongs to another account.'

interface Start {
  assessment: Assessment | null
  example: Example | null
}

/**
 * What the server holds for assessment `id`, or the example for a new one
 * (`id` null). Null when no teacher is signed in.
 */
async function loadStart(id: string | null): Promise<Start | null> {
  const session = await getSession()
  if (!session.teacher) return null
  if (id === null) return { assessment: null, example: await getExample() }
  try {
    return { assessment: await getAssessment(id), example: null }
  } catch (caught) {
    // Deleted, or another teacher's: the server does not say which.
    if (caught instanceof ApiError && caught.status === 404) {
      throw new ApiError(404, 'not_found', NOT_FOUND_MESSAGE)
    }
    throw caught
  }
}

/**
 * The lifecycle behind one assessment's views: loading what the server holds,
 * reloading it (in place or from scratch), taking over conflicts and counting
 * writes in flight. It owns the assessment, the example and the state the
 * person at the device has entered; the views own the rest. `assessmentId` is
 * the assessment in the address (null for a new one); `onReload` resets the
 * views' own state when everything is loaded again.
 */
export function useSessionLifecycle(
  assessmentId: string | null,
  onReload: () => void,
) {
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
  // remembers for this assessment. A teacher opening an approved assessment
  // for the first time starts at the student sign-in controls.
  const [entered, setEntered] = useState<AssessmentState | null>(null)
  // Announced after a conflict made the app reload what the server holds.
  const [notice, setNotice] = useState('')
  // State-changing actions in flight; the page is busy while any runs.
  const [writes, setWrites] = useState(0)
  // Bumped whenever the app reloads; responses from before are ignored.
  const [generation, setGeneration] = useState(0)
  const generationRef = useRef(0)
  // Counts view transitions (see transition()).
  const transitionsRef = useRef(0)

  // What to load: the address's assessment, or the one this page created since.
  const loadIdRef = useRef(assessmentId)
  const loadedId = assessment?.id
  useEffect(() => {
    loadIdRef.current = loadedId ?? assessmentId
  }, [loadedId, assessmentId])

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
    loadStart(loadIdRef.current).then(
      (start) => {
        if (!applies()) return
        if (start === null) {
          // Signed out, here or in another tab: nothing here can be saved now.
          navigate('/login', { replace: true, force: true })
          return
        }
        setAssessment(start.assessment)
        setExample(start.example)
        // Only a load with nothing entered yet; refresh() keeps what was. It
        // enters what this device last entered, so a reload keeps a handoff.
        const remembered = start.assessment && readEntered(start.assessment.id)
        setEntered(
          (current) =>
            current ??
            remembered ??
            (start.assessment?.state === 'review' ? 'review' : 'setup'),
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

  useEffect(() => {
    if (loadedId && entered) {
      rememberEntered({ id: loadedId, state: entered })
    }
  }, [loadedId, entered])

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
      // Signed in or out in another tab: nothing of the old session may survive,
      // so reload everything (which also fetches the new token).
      reload()
      setNotice(SESSION_CHANGED_NOTICE) // after reload(), which clears it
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

  // A load is running until its attempt has settled.
  const loadPending = settledAttempt !== attempt

  return {
    status,
    error,
    example,
    assessment,
    setAssessment,
    entered,
    enter: setEntered,
    notice,
    loadPending,
    writing: writes > 0,
    beginWrite,
    handleConflict,
    transition,
    refresh,
    reload,
  }
}
