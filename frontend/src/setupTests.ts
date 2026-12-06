import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)
// jsdom keeps localStorage for every test of a file; each starts without it.
// Files run in the node environment have none.
afterEach(() => globalThis.localStorage?.clear())
// Tests that render the app set the address they need (test/session.ts).
afterEach(() => globalThis.history?.replaceState(null, '', '/'))
