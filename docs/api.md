# HTTP API

The rules every request of the JSON API follows. The endpoints themselves
are in the generated reference below; [architecture.md](architecture.md)
explains how the server enforces both, and [api-example.md](api-example.md)
walks through one assessment with `curl`.

## The reference

The per-endpoint reference is an OpenAPI 3.0.3 document generated from the
code: `backend/studio/openapi.py` builds it from each handler's `@operation`
description and docstring and from the pydantic models. Read it as:

- Swagger UI at `/api/docs` while the app runs
  (<http://127.0.0.1:8000/api/docs>);
- the committed [openapi.json](openapi.json);
- `GET /api/openapi.json`.

`make openapi` rewrites the committed copy; a backend test fails when it
differs from what the code produces. The version is 3.0 because the Swagger
UI that `swagger-ui-bundle` ships (4.15.5) does not read 3.1. Operations are
grouped into Session, Assessments, Setup, Interview, Report and Service.

**Trying a write in Swagger UI.** Run `GET /session`, copy `csrfToken` from
the response and paste it into `csrfToken` under **Authorize**. Leave
`sessionCookie` blank. The browser sends the cookie automatically. If
`teacher` is `null`, run `POST /auth/register` or `POST /auth/login`. Replace
the value under **Authorize** with the new `csrfToken` from that response
before making assessment requests. Swagger UI and the app share the browser
session and use the same Web Lock for session loads and account changes.

## Conventions

- **Base path** `/api`. Bodies are JSON with camelCase names; the body is
  read as JSON whatever the `Content-Type`. Requests also accept the
  snake_case spelling of a field (`source_text`); clients should send
  camelCase. Request bodies are strict: no type coercion (`"1"` is not a
  number) and unknown fields are rejected. Timestamps are ISO 8601 UTC.
- **Session.** `GET /api/session` creates an anonymous session on the first
  visit and sets the `studio_session` cookie. It returns `csrfToken` and
  `teacher`. `teacher` is `null` before sign-in. Registration and sign-in
  replace the cookie and CSRF token. Use both replacements in subsequent
  requests. `POST /api/auth/logout` invalidates the session. Assessments
  stay with the teacher account. API responses carry `Cache-Control: no-store`.
- **CSRF.** Every request that matches a route with a method other than GET,
  HEAD or OPTIONS must send `X-CSRF-Token`. A missing or wrong token, or a
  session revoked before an assessment operation begins, returns `403 csrf_failed`.
- **Revision.** Each assessment has an integer `revision`: 1 after create,
  plus one after a setup edit, approval and completion. Those writes and
  drafting send the revision the client last saw; any other value answers
  `409 stale_revision` and changes nothing. Answers and decisions carry none:
  the last write wins.
- **Client ids.** The client creates the assessment with
  `PUT /api/assessments/{assessmentId}` and a random UUID of its choice;
  repeating the request returns the stored assessment. A create with an id
  another teacher holds answers `404`, so a guessable id would collide and
  reveal taken ids. Goal and question ids come from the server.
- **Size.** A request body may be at most 64 KiB; it is checked where the
  handler reads the body (`413` beyond). GET and DELETE bodies are never
  read, so never rejected for size.

**Order of checks.** The first failure is reported:

1. Routing: an unknown path or a path id that is not a UUID `404`, a wrong
   method `405`, with or without a token.
2. CSRF on writes: `403`.
3. Signed-in teacher for `/assessments` operations: `401 not_signed_in`.
   Registration, sign-in and sign-out require a session for the CSRF check.
   `GET /health`, `/example` and `/openapi.json` are public.
4. The body's schema: `413`, `400`, `422`.
5. Account operations check the sign-in limit (`429`), credentials (`401`)
   or email uniqueness (`409 email_taken`). Assessment operations that carry
   CSRF recheck the session (`403`) before checking ownership (`404`).
6. State: `409 invalid_state`.
7. Revision, where carried: `409 stale_revision`. For answers and decisions,
   the question or goal instead: `404` if it is not part of the assessment.
8. Domain rules: `422`, `409`.

So a stale revision with a blank prompt answers `422`, and an unknown
question or goal id in the wrong state answers `409 invalid_state`.

The reference states each domain rule; where an operation has several, the
first that fails is reported, in this order:

- **Approval:** question by question, `questions.N.goalId`, then
  `questions.N.lineEnd`; after all questions, `questions` for a goal without
  one.
- **Decision:** `citedQuestionIds` for a repeated citation, then for one of
  another goal, then for the citation the decision needs; then `note`.
  (`pending` is not a value a request can send; the schema refuses it.)

**Errors** have the body `{"code", "message", "field"?}`. The contract is
`code` and, on `validation_error`, `field`; `message` is plain English for
people and never echoes the submitted value. Each operation in the reference
lists the codes it answers and when. Routing adds two that no operation
lists: `404 not_found` for an unknown path and `405 method_not_allowed`
(with an `Allow` header).
