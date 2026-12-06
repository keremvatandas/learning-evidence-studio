import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LEAVE_PROMPT, Link, matchRoute, navigate, useRoute } from './router'
import { useLeaveWarning } from './useLeaveWarning'

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function Where({ unsaved = false }: { unsaved?: boolean }) {
  useLeaveWarning(unsaved)
  return <p>{JSON.stringify(useRoute())}</p>
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('matchRoute', () => {
  it.each([
    ['/login', { name: 'login' }],
    ['/assessments', { name: 'assessments' }],
    ['/assessments/new', { name: 'workspace', id: null }],
    [`/assessments/${ID}`, { name: 'workspace', id: ID }],
    [`/assessments/${ID.toUpperCase()}`, { name: 'workspace', id: ID }],
    ['/assessments/not-an-id', { name: 'home' }],
    ['/', { name: 'home' }],
  ])('%s', (path, route) => {
    expect(matchRoute(path)).toEqual(route)
  })
})

describe('navigate', () => {
  it('pushes the address and re-renders the route', () => {
    render(<Where />)

    act(() => {
      navigate('/login')
    })

    expect(location.pathname).toBe('/login')
    expect(screen.getByText('{"name":"login"}')).toBeInTheDocument()
  })

  it('asks before leaving unsaved changes and stays when told to', () => {
    history.replaceState(null, '', '/assessments/new')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<Where unsaved />)

    let moved = true
    act(() => {
      moved = navigate('/assessments')
    })

    expect(confirm).toHaveBeenCalledWith(LEAVE_PROMPT)
    expect(moved).toBe(false)
    expect(location.pathname).toBe('/assessments/new')
  })

  it('does not ask when forced', () => {
    const confirm = vi.spyOn(window, 'confirm')
    render(<Where unsaved />)

    act(() => {
      navigate('/login', { replace: true, force: true })
    })

    expect(confirm).not.toHaveBeenCalled()
    expect(location.pathname).toBe('/login')
  })

  it('undoes Back when the person stays with unsaved changes', () => {
    render(<Where unsaved />)
    act(() => {
      navigate('/assessments/new', { force: true })
    })
    vi.spyOn(window, 'confirm').mockReturnValue(false)

    // The browser has already moved back when popstate fires.
    history.replaceState(null, '', '/assessments')
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(location.pathname).toBe('/assessments/new')
  })
})

describe('Link', () => {
  it('follows the link without reloading the page', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Where />
        <Link to="/assessments">Your assessments</Link>
      </>,
    )

    await user.click(screen.getByRole('link', { name: 'Your assessments' }))

    expect(location.pathname).toBe('/assessments')
    expect(screen.getByText('{"name":"assessments"}')).toBeInTheDocument()
  })
})
