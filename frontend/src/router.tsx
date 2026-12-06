import { useSyncExternalStore, type MouseEvent, type ReactNode } from 'react'
import { hasUnsavedChanges } from './useLeaveWarning'

/** The app's pages. Flask serves index.html at exactly these addresses (app.py). */
export type Route =
  | { name: 'login' }
  | { name: 'student' }
  | { name: 'teacher-settings' }
  | { name: 'assessments' }
  | { name: 'workspace'; id: string | null }
  | { name: 'home' }

export const LEAVE_PROMPT =
  'Leave this page? Changes you have not saved will be lost.'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The page for an address; anything unknown opens sign-in. */
export function matchRoute(pathname: string): Route {
  if (pathname === '/login') return { name: 'login' }
  if (pathname === '/student') return { name: 'student' }
  if (pathname === '/teacher/settings') return { name: 'teacher-settings' }
  if (pathname === '/assessments') return { name: 'assessments' }
  if (pathname === '/assessments/new') return { name: 'workspace', id: null }
  const id = /^\/assessments\/([^/]+)$/.exec(pathname)?.[1]
  return id !== undefined && UUID.test(id)
    ? { name: 'workspace', id: id.toLowerCase() }
    : { name: 'home' }
}

const listeners = new Set<() => void>()
// The address on screen, to return to when the person stays after Back.
let shown = location.pathname

function notify() {
  shown = location.pathname
  for (const listener of listeners) listener()
}

// ponytail: Back cannot be cancelled, only undone with a new entry, so Forward
// then leads to the refused page. A real router has the same limit.
window.addEventListener('popstate', () => {
  if (hasUnsavedChanges() && !window.confirm(LEAVE_PROMPT)) {
    history.pushState(null, '', shown)
    return
  }
  notify()
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The route of the current address; re-renders on navigate(), Back and Forward. */
export function useRoute(): Route {
  return matchRoute(useSyncExternalStore(subscribe, () => location.pathname))
}

/**
 * Go to `path` without reloading. While a view has unsaved changes this asks
 * first, unless `force` (the address only catches up, or nothing can be saved
 * any more). Returns false if the person stayed.
 */
export function navigate(
  path: string,
  { replace = false, force = false } = {},
): boolean {
  if (!force && hasUnsavedChanges() && !window.confirm(LEAVE_PROMPT)) {
    return false
  }
  if (replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  notify()
  return true
}

interface LinkProps {
  to: string
  className?: string
  children: ReactNode
}

/** A link the app follows itself; a modified click (new tab) is left to the browser. */
export function Link({ to, className, children }: LinkProps) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    navigate(to)
  }
  return (
    <a href={to} className={className} onClick={follow}>
      {children}
    </a>
  )
}
