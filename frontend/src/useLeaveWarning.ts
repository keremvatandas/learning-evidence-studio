import { useEffect } from 'react'

// How many mounted views hold unsaved changes; in-app navigation asks while any does.
let unsaved = 0

/** True while a view has unsaved changes (router.tsx asks before leaving). */
export function hasUnsavedChanges(): boolean {
  return unsaved > 0
}

/** While `active`, the browser and the app's own navigation ask before leaving. */
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return
    unsaved += 1
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Browsers from before `preventDefault` counted here ask only for this.
      event.returnValue = true
    }
    window.addEventListener('beforeunload', ask)
    return () => {
      unsaved -= 1
      window.removeEventListener('beforeunload', ask)
    }
  }, [active])
}
