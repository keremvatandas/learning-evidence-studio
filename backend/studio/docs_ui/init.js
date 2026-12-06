// A file of its own because the docs' Content-Security-Policy allows no inline script.
// validatorUrl: null stops Swagger UI from sending the document to its public validator.
//
// GET /api/session creates the session when the browser has none. The app sends it under
// a Web Lock (frontend/src/api.ts) so that two tabs cannot each create one and end up
// with a cookie of one session and the CSRF token of the other; "Try it out" takes the
// same lock for session loads and account changes, with the app's 15 s timeout.
const SESSION_LOCK = 'learning-evidence-studio:session'
const REQUEST_TIMEOUT_MS = 15_000

const ACCOUNT_PATHS = new Set(['/api/auth/register', '/api/auth/login', '/api/auth/student', '/api/auth/logout'])

function changesSession(request) {
  const path = new URL(request.url, window.location.href).pathname
  return (
    (request.method === 'GET' && path === '/api/session') ||
    (request.method === 'POST' && ACCOUNT_PATHS.has(path))
  )
}

window.ui = SwaggerUIBundle({
  url: '/api/openapi.json',
  dom_id: '#swagger-ui',
  validatorUrl: null,
  requestInterceptor: (request) => {
    if (navigator.locks && changesSession(request)) {
      // Swagger UI's HTTP client sends a request with `userFetch` when it has one.
      request.userFetch = (url, init) =>
        navigator.locks.request(SESSION_LOCK, () =>
          fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
        )
    }
    return request
  },
})
