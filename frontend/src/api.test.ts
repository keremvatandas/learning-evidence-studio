// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  completeInterview,
  createAssessment,
  deleteAssessment,
  getDashboard,
  getExample,
  getHealth,
  getSession,
  login,
  logout,
  register,
  saveAnswer,
  saveReview,
  saveSetup,
} from './api'

const fetchMock = vi.fn<typeof fetch>()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('getHealth', () => {
  it('requests /api/health as JSON and returns the body', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'ok' }))

    await expect(getHealth()).resolves.toEqual({ status: 'ok' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/health')
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json')
  })

  it('turns the backend error shape into an ApiError', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          code: 'invalid_title',
          message: 'Title is required.',
          field: 'title',
        },
        422,
      ),
    )

    const error = await getHealth().catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 422,
      code: 'invalid_title',
      message: 'Title is required.',
      field: 'title',
    })
  })

  it('reports an error without the backend shape by its status', async () => {
    fetchMock.mockResolvedValue(new Response('Bad Gateway', { status: 502 }))

    await expect(getHealth()).rejects.toMatchObject({
      status: 502,
      code: 'unexpected_response',
    })
  })

  it('maps a network failure to network_error with status 0', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(getHealth()).rejects.toMatchObject({
      status: 0,
      code: 'network_error',
    })
  })
})

describe('CSRF protection', () => {
  const ID = '11111111-1111-4111-8111-111111111111'

  it('shares one in-flight session request between callers', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ csrfToken: 'only', teacher: null }),
    )

    const [first, second] = await Promise.all([getSession(), getSession()])

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(second).toBe(first)
  })

  it('lets separate tabs share the replacement cookie after a reset', async () => {
    vi.resetModules()
    const secondTab = await import('./api')
    let cookie: string | null = null
    let created = 0
    fetchMock.mockImplementation(async () => {
      // Requests carry the cookie at dispatch. Set-Cookie arrives with the response.
      const session = cookie ?? `replacement-${++created}`
      await new Promise((resolve) => setTimeout(resolve, 0))
      cookie = session
      return jsonResponse({ csrfToken: session, teacher: null })
    })

    const [first, second] = await Promise.all([
      getSession(),
      secondTab.getSession(),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(created).toBe(1)
    expect(first.csrfToken).toBe(second.csrfToken)
  })

  it('gives up on a hanging session load so other tabs can load theirs', async () => {
    const timeout = new AbortController()
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeout.signal)
    vi.resetModules()
    const secondTab = await import('./api')
    fetchMock
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason),
            ),
          ),
      )
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 't2', teacher: null }))

    const first = getSession()
    const second = secondTab.getSession()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(timeoutSpy).toHaveBeenCalledWith(15_000)
    timeout.abort(new DOMException('Timed out.', 'TimeoutError'))

    await expect(first).rejects.toMatchObject({ code: 'network_error' })
    await expect(second).resolves.toMatchObject({ csrfToken: 't2' })
  })

  it('maps a session load that times out while reading the body', async () => {
    const timeout = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"csrfToken":'))
        timeout.signal.addEventListener('abort', () =>
          stream.error(timeout.signal.reason),
        )
      },
    })
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }))

    const loading = getSession()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    timeout.abort(new DOMException('Timed out.', 'TimeoutError'))

    await expect(loading).rejects.toMatchObject({ code: 'network_error' })
  })

  it('explains how to open a session when Web Locks are unavailable', async () => {
    vi.stubGlobal('navigator', {})
    await expect(getSession()).rejects.toMatchObject({
      code: 'session_lock_unavailable',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('names the local address to open when the page is not a secure context', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('isSecureContext', false)
    vi.stubGlobal('location', new URL('http://0.0.0.0:8000/'))

    await expect(getSession()).rejects.toMatchObject({
      code: 'session_lock_unavailable',
      message: expect.stringContaining(
        'open http://localhost:8000 on this computer',
      ),
    })
  })

  it('sends the token from getSession on every write', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ csrfToken: 'token-1', teacher: null }),
      )
      .mockResolvedValueOnce(jsonResponse({ state: 'review', revision: 3 }))

    await getSession()
    await completeInterview(ID, 2)

    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe(`/api/assessments/${ID}/completion`)
    expect(init?.method).toBe('PUT')
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('token-1')
    expect(JSON.parse(String(init?.body))).toEqual({
      revision: 2,
      confirmSkipped: true,
    })
  })

  it('does not send the token on reads', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ csrfToken: 'token-1', teacher: null }),
      )
      .mockResolvedValueOnce(jsonResponse({ status: 'ok' }))

    await getSession()
    await getHealth()

    const [, init] = fetchMock.mock.calls[1]
    expect(new Headers(init?.headers).has('X-CSRF-Token')).toBe(false)
  })

  it('signs out with POST, then sends no token until the next session load', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ csrfToken: 'token-1', teacher: null }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    await getSession()
    await expect(logout()).resolves.toBeUndefined()
    await deleteAssessment(ID)

    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe('/api/auth/logout')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('token-1')
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[2]
    expect(deleteUrl).toBe(`/api/assessments/${ID}`)
    expect(deleteInit?.method).toBe('DELETE')
    expect(new Headers(deleteInit?.headers).has('X-CSRF-Token')).toBe(false)
  })

  it('signs in under the session lock and keeps the new token', async () => {
    const lock = vi.spyOn(navigator.locks, 'request')
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ csrfToken: 'anonymous', teacher: null }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          csrfToken: 'signed-in',
          teacher: { id: 't', email: 'ada@example.com' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ state: 'review', revision: 3 }))

    await getSession()
    lock.mockClear()
    await login('ada@example.com', 'correct horse')
    expect(lock).toHaveBeenCalledOnce()
    await completeInterview(ID, 2)

    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe('/api/auth/login')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('anonymous')
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'ada@example.com',
      password: 'correct horse',
    })
    expect(lock).toHaveBeenLastCalledWith(
      'learning-evidence-studio:session',
      expect.any(Function),
    )
    const [, write] = fetchMock.mock.calls[2]
    expect(new Headers(write?.headers).get('X-CSRF-Token')).toBe('signed-in')
  })

  it.each([
    ['login', login, '/api/auth/login'],
    ['register', register, '/api/auth/register'],
  ])('holds back a session load until %s answers', async (_, signIn, path) => {
    let answer: (response: Response) => void = () => {}
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce(
        jsonResponse({ csrfToken: 'after', teacher: null }),
      )

    const signingIn = signIn('ada@example.com', 'correct horse')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const loading = getSession()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe(path)
    answer(jsonResponse({ csrfToken: 'signed-in', teacher: null }))
    await signingIn
    await loading
    expect(fetchMock.mock.calls[1][0]).toBe('/api/session')
  })

  it('finishes reading the dashboard before another tab can sign out', async () => {
    const teacher = { id: 't', email: 'ada@example.com' }
    let answer: (response: Response) => void = () => {}
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'signed-in', teacher }))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    const dashboard = getDashboard()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const signingOut = logout()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/session',
      '/api/assessments',
    ])
    answer(jsonResponse({ assessments: [{ id: ID }] }))
    await expect(dashboard).resolves.toEqual({ teacher, items: [{ id: ID }] })
    await signingOut
    expect(fetchMock.mock.calls[2][0]).toBe('/api/auth/logout')
  })

  it('treats a session revoked while loading the dashboard as signed out', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          csrfToken: 't',
          teacher: { id: 't', email: 'ada@example.com' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ code: 'not_signed_in', message: 'Sign in.' }, 401),
      )

    await expect(getDashboard()).resolves.toBeNull()
  })
})

describe('write endpoints', () => {
  const ID = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'

  function lastRequest() {
    const [url, init] = fetchMock.mock.calls.at(-1) ?? []
    return { url, method: init?.method, body: JSON.parse(String(init?.body)) }
  }

  it('creates an assessment under the client-chosen id', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 201))
    const input = {
      title: 'T',
      sourceFilename: 'a.py',
      sourceText: 'x\n',
      goals: [{ text: 'G' }],
    }

    await createAssessment(ID, input)

    expect(lastRequest()).toEqual({
      url: `/api/assessments/${ID}`,
      method: 'PUT',
      body: input,
    })
  })

  it('replaces the setup at the revision the client saw', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}))
    const input = {
      title: 'T',
      sourceFilename: 'a.py',
      sourceText: 'x\n',
      goals: [{ text: 'G' }],
    }

    await saveSetup(ID, 4, input)

    expect(lastRequest()).toEqual({
      url: `/api/assessments/${ID}/setup`,
      method: 'PUT',
      body: { revision: 4, ...input },
    })
  })

  it('saves an answer for one question', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}))

    await saveAnswer(ID, OTHER, { status: 'skipped', text: '' })

    expect(lastRequest()).toEqual({
      url: `/api/assessments/${ID}/answers/${OTHER}`,
      method: 'PUT',
      body: { status: 'skipped', text: '' },
    })
  })

  it('saves a review for one goal', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}))
    const input = {
      decision: 'follow_up' as const,
      note: 'Ask again',
      citedQuestionIds: [OTHER],
    }

    await saveReview(ID, OTHER, input)

    expect(lastRequest()).toEqual({
      url: `/api/assessments/${ID}/reviews/${OTHER}`,
      method: 'PUT',
      body: input,
    })
  })
})

describe('request time limit', () => {
  /** Stub every request's time limit with a signal the test aborts. */
  function stubTimeout() {
    const timeout = new AbortController()
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    const abort = () =>
      timeout.abort(new DOMException('Timed out.', 'TimeoutError'))
    return { spy, signal: timeout.signal, abort }
  }

  const hangUntilAborted: typeof fetch = (_url, init) =>
    new Promise((_, reject) =>
      init?.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason),
      ),
    )

  it.each([
    ['a read', () => getExample()],
    [
      'a write',
      () => saveAnswer('a', 'q', { status: 'answered', text: 'Answer' }),
    ],
  ])('gives up on %s that hangs', async (_, send) => {
    const timeout = stubTimeout()
    fetchMock.mockImplementation(hangUntilAborted)

    const sending = send()
    expect(timeout.spy).toHaveBeenCalledWith(15_000)
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeout.signal)
    timeout.abort()

    await expect(sending).rejects.toMatchObject({ code: 'network_error' })
  })

  it('maps a time-out while reading an error body to network_error', async () => {
    const timeout = stubTimeout()
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"code":'))
        timeout.signal.addEventListener('abort', () =>
          stream.error(timeout.signal.reason),
        )
      },
    })
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 503 }))

    const loading = getExample()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    timeout.abort()

    await expect(loading).rejects.toMatchObject({ code: 'network_error' })
  })
})
