import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getHealth } from './api'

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
