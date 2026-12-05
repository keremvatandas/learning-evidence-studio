/**
 * True if leaving the page now would ask first: the event is cancelled (the
 * standard way) and `returnValue` is set (what older browsers look at).
 */
export function leaveBlocked() {
  const event = new Event('beforeunload', { cancelable: true })
  let legacy: unknown
  Object.defineProperty(event, 'returnValue', {
    get: () => legacy,
    set: (value: unknown) => {
      legacy = value
    },
  })
  window.dispatchEvent(event)
  return event.defaultPrevented && legacy === true
}
