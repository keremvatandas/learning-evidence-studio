import { createContext, useContext, useState } from 'react'

/** What the app shell does for every action a view runs. */
export interface ActionHost {
  /** Called when a state-changing action starts; returns its end callback. */
  beginWrite: () => () => void
  /** Take over a failure only fresh server state resolves; true if taken. */
  handleConflict: (error: unknown) => boolean
  /** True while any state-changing action is in flight. */
  writing: boolean
}

export const ActionHostContext = createContext<ActionHost>({
  beginWrite: () => () => {},
  handleConflict: () => false,
  writing: false,
})

/**
 * Runs a user action: `pending` while it runs, `error` when it failed in a way
 * the view should show. Conflicts go to the app shell instead. The shell passes
 * `ownHost` for actions it runs itself, outside its own context provider.
 */
export function useAction(ownHost?: ActionHost) {
  const contextHost = useContext(ActionHostContext)
  const host = ownHost ?? contextHost
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)

  async function run(
    action: () => Promise<void>,
    { changesState = true } = {},
  ): Promise<void> {
    setPending(true)
    setError(null)
    const endWrite = changesState ? host.beginWrite() : () => {}
    try {
      await action()
    } catch (caught) {
      if (!host.handleConflict(caught)) setError(caught)
    } finally {
      endWrite()
      setPending(false)
    }
  }

  return { run, pending, error, clearError: () => setError(null) }
}
