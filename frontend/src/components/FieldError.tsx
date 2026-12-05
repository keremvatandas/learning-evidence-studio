/** The server's reason a field was rejected, shown under that field. */
export function FieldError({
  id,
  message,
}: {
  id: string
  message: string | null
}) {
  return message ? (
    <p id={id} className="field-error" role="alert">
      {message}
    </p>
  ) : null
}
