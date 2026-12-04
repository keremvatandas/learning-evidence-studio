import { createContext, useContext, useState } from 'react'

/** What the app shell does for every action a view runs. */
export interface ActionHost {
  /** Take over a failure only fresh server state resolves; true if taken. */
  handleConflict: (error: unknown) => boolean
}

export const ActionHostContext = createContext<ActionHost>({
  handleConflict: () => false,
})

/**
 * Runs a user action: `pending` while it runs, `error` when it failed in a way
 * the view should show. Conflicts go to the app shell instead.
 */
export function useAction() {
  const host = useContext(ActionHostContext)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)

  async function run(action: () => Promise<void>): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await action()
    } catch (caught) {
      if (!host.handleConflict(caught)) setError(caught)
    } finally {
      setPending(false)
    }
  }

  return { run, pending, error, clearError: () => setError(null) }
}
