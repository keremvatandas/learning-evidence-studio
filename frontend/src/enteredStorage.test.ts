import { afterEach, describe, expect, it, vi } from 'vitest'
import { readEntered, rememberEntered } from './enteredStorage'

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const KEY = 'learning-evidence-studio:entered'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('entered storage', () => {
  it('reads back the remembered state for the same assessment only', () => {
    rememberEntered({ id: ID, state: 'interview' })

    expect(readEntered(ID)).toBe('interview')
    expect(readEntered(OTHER_ID)).toBeNull()
  })

  it('forgets the record', () => {
    rememberEntered({ id: ID, state: 'review' })
    rememberEntered(null)

    expect(readEntered(ID)).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it.each([
    '{not json',
    'null',
    '"review"',
    JSON.stringify({ id: ID }),
    JSON.stringify({ id: ID, state: 'done' }),
    JSON.stringify({ id: 42, state: 'review' }),
  ])('ignores %s', (stored) => {
    localStorage.setItem(KEY, stored)

    expect(readEntered(ID)).toBeNull()
  })

  it('ignores storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(readEntered(ID)).toBeNull()
    expect(() => rememberEntered({ id: ID, state: 'review' })).not.toThrow()
    expect(() => rememberEntered(null)).not.toThrow()
  })

  it('ignores storage that is unavailable', () => {
    vi.stubGlobal('localStorage', undefined)

    expect(readEntered(ID)).toBeNull()
    expect(() => rememberEntered({ id: ID, state: 'review' })).not.toThrow()
  })
})
