import type { ReactNode } from 'react'

/** The page header: the app's name and the page's own actions, if any. */
export function AppHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="app-header">
      <div className="app-header__inner">
        <p className="app-name">Learning Evidence Studio</p>
        {children}
      </div>
    </header>
  )
}
