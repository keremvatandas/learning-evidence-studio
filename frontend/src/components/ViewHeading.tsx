import { useLayoutEffect, useRef } from 'react'

/**
 * The view's single h1. When it appears or changes it names the document and
 * takes focus, so screen reader and keyboard users start at the new view.
 */
export function ViewHeading({ children }: { children: string }) {
  const ref = useRef<HTMLHeadingElement>(null)

  // In the commit, not after it: the new view is never shown without focus.
  useLayoutEffect(() => {
    document.title = `${children} · Learning Evidence Studio`
    ref.current?.focus()
  }, [children])

  return (
    <h1 ref={ref} tabIndex={-1} className="view-heading">
      {children}
    </h1>
  )
}
