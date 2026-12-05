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
grouped by step: Session, Setup, Interview, Report, and Service for health
and the document itself.

**Trying a write in Swagger UI.** Run `GET /session`, copy `csrfToken` from
the response, press **Authorize** and paste it into `csrfToken`. Leave
`sessionCookie` empty: on the same origin the browser sends the real cookie
itself. Swagger UI on the same origin shares the session with the app's UI
in that browser, so a write there changes what the app shows, and
`DELETE /session` is Start over for both.

## Conventions

- **Base path** `/api`. Bodies are JSON with camelCase names; the body is
  read as JSON whatever the `Content-Type`. Requests also accept the
  snake_case spelling of a field (`source_text`); clients should send
  camelCase. Request bodies are strict: no type coercion (`"1"` is not a
  number) and unknown fields are rejected. Timestamps are ISO 8601 UTC. A
  path id that is not a UUID answers `404`. Lists in responses are ordered:
  goals and questions by position, answers and citations by their question's
  position, coverage by factor first.
- **Session.** `GET /api/session` creates an anonymous session on the first
  visit and sets the `studio_session` cookie; send it with every request.
  Its body carries `csrfToken`, which stays the same for the session.
- **CSRF.** Every request that matches a route with a method other than GET,
  HEAD or OPTIONS must send `X-CSRF-Token`; without a session or with a
  missing or wrong token it answers `403 csrf_failed`.
- **Revision.** Each assessment has an integer `revision`: 1 after create,
  plus one after a setup edit, approval and completion. Those writes and
  drafting send the revision the client last saw; any other value answers
  `409 stale_revision` and changes nothing. Answers and decisions carry none:
  the last write wins.
- **Client ids.** The client creates the assessment with
  `PUT /api/assessments/{assessmentId}` and a random UUID of its choice;
  repeating the request returns the stored assessment. A create with an id
  another session holds answers `404`, so a guessable id would collide and
  reveal taken ids. Goal and question ids come from the server.
- **Size.** A request body may be at most 64 KiB; it is checked where the
  handler reads the body (`413` beyond). GET and DELETE bodies are never
  read, so never rejected for size.

**Order of checks.** The first failure is reported:

1. Routing: unknown path `404`, wrong method `405`, with or without a token.
2. CSRF on writes: `403`.
3. Session: a read without one answers `404`.
4. The body's schema: `413`, `400`, `422`.
5. Ownership of the assessment: `404`.
6. State: `409 invalid_state`.
7. Revision, where carried: `409 stale_revision`. For answers and decisions,
   the question or goal instead: `404` if it is not part of the assessment.
8. Domain rules: `422`, `409`.

So a stale revision with a blank prompt answers `422`, and an unknown
question or goal id in the wrong state answers `409 invalid_state`.

The domain rules name these fields, in this order:

- **Approval:** question by question, `questions.N.goalId` (not a goal of
  this assessment), then `questions.N.lineEnd` (before `lineStart`, or past
  the last source line); then `questions` when a goal has no question. A
  `lineStart` below 1 already fails the schema.
- **Answer:** `text` (blank for `answered`, not `""` for `skipped`).
- **Completion:** `409 unanswered_questions`.
- **Decision:** `decision` (`pending` passes the schema and is refused
  here); then `citedQuestionIds` for a repeated citation, then for one of
  another goal, then for the citation a decision needs (`sufficient`: an
  answered question; `follow_up`: any question); then `note`, which
  `follow_up` needs.

**Errors** have the body `{"code", "message", "field"?}`:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` | The body is not valid JSON. |
| 403 | `csrf_failed` | A write without a live session or the matching `X-CSRF-Token`; also a create or Start over whose session was deleted meanwhile. |
| 404 | `not_found` | Unknown path, an id that does not exist or belongs to another session, or a read without a session. |
| 405 | `method_not_allowed` | The path exists but not for this method. |
| 409 | `invalid_state` | The assessment's state does not allow the request. |
| 409 | `stale_revision` | The request's `revision` is not the stored one. |
| 409 | `assessment_exists` | The session already has an assessment with another id. |
| 409 | `unanswered_questions` | Completion without `confirmSkipped: true` while questions have no answer. |
| 413 | `request_entity_too_large` | The handler read a body over 64 KiB. |
| 422 | `validation_error` | A value breaks a schema or domain rule. |
| 500 | `internal_error` | Unexpected; details are logged on the server only. |
| 503 | `busy` | SQLite reported a busy or locked database after waiting up to its busy timeout (5 s by default); the API only maps that error. Retry. |

The contract is `code` and, on `validation_error`, `field`: the dotted path
of the first invalid value (`questions.0.lineEnd`), absent when the whole
body has the wrong shape. `message` is plain English for people and never
echoes the submitted value.
