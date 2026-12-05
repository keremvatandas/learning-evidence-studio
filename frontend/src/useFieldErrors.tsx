import { useId, useLayoutEffect } from 'react'
import { ApiError } from './api'
import { FieldError } from './components/FieldError'

/**
 * Server field errors for one form. Each control is keyed by the field path the
 * server reports for it (e.g. "goals.1.text"). A 422 naming a control the form
 * `shows` appears under that control and moves focus to it; otherwise `shown`
 * is false and the form shows the error as an alert.
 */
export function useFieldErrors(
  error: unknown,
  shows: (field: string) => boolean,
) {
  const ids = useId()
  const field =
    error instanceof ApiError &&
    error.status === 422 &&
    error.field !== undefined &&
    shows(error.field)
      ? error.field
      : null
  const message = error instanceof ApiError ? error.message : null

  // In the commit, as ViewHeading does: never shown without focus.
  useLayoutEffect(() => {
    if (field !== null) document.getElementById(`${ids}-${field}`)?.focus()
  }, [error, field, ids])

  const id = (key: string) => `${ids}-${key}`
  const errorId = (key: string) => (field === key ? `${id(key)}-error` : null)

  return {
    id,
    shown: field !== null,
    /** The id of the error shown for `key`, if any (for aria-describedby). */
    errorId,
    /** Ties a control to its label and to its error. */
    control: (key: string) => ({
      id: id(key),
      'aria-invalid': field === key,
      'aria-describedby': errorId(key) ?? undefined,
    }),
    errorBelow: (key: string) => (
      <FieldError
        id={`${id(key)}-error`}
        message={field === key ? message : null}
      />
    ),
  }
}

export type FieldErrors = ReturnType<typeof useFieldErrors>
