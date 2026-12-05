# HTTP API

This is the reference for the JSON API that the UI uses. It is enough to
write another client. How the server enforces it is in
[architecture.md](architecture.md); the README covers running the app.

## Conventions

**Base path.** Every endpoint is under `/api`. With `make dev` the API
listens on `http://127.0.0.1:8000`; in the container the same port serves
the UI as well.

**JSON.** Request and response bodies are JSON with camelCase names
(`sourceFilename`, `citedQuestionIds`). The server reads the raw body as JSON
whatever the `Content-Type`. Request bodies are validated strictly: no type
coercion (`"1"` is not a number, `1` is not a boolean) and unknown fields are
rejected. The snake_case spelling of a field name is also accepted, because
the models allow population by field name; clients should send camelCase.
Timestamps are ISO 8601 in UTC, for example `2026-12-05T20:43:30.181710Z`.
Ids are UUIDs; a path segment that is not a UUID answers `404`.

**Session cookie.** `GET /api/session` creates an anonymous session on the
first visit and sets the `studio_session` cookie (`HttpOnly`,
`SameSite=Strict`, `Path=/`, no expiry, `Secure` when the server is
configured for HTTPS). Send the cookie with every request. A cookie the
server does not know is treated as no cookie.

**CSRF token.** The body of `GET /api/session` contains `csrfToken`. Every
request that matches an API route with a method other than GET, HEAD or
OPTIONS must send it as `X-CSRF-Token`. A missing session, missing header or
wrong token answers `403 csrf_failed`. Routing comes first: an unknown path
answers `404` and a wrong method `405`, with or without a token. The token
stays the same for the life of the session.

**Revision.** Each assessment has an integer `revision`: 1 after create, plus
one after a setup edit, after approval and after completion. Answers, drafts
and decisions leave it unchanged. The setup edit, drafts, approval and
completion requests carry the revision the client last saw; any other value
answers `409 stale_revision` and changes nothing. The revision is checked
after the body's schema, ownership of the assessment and state, and before
the domain rules
(see the order below). Read the current value from `GET /api/session` or
`GET /api/assessments/{id}`.

**Client-generated ids.** The client chooses the assessment id and creates
it with `PUT /api/assessments/{id}`. Repeating the same request is safe: it
returns the stored assessment. Use a random UUID: a create with an id that
another session holds answers `404` instead of creating, so a guessable id
could collide and would let a client tell taken ids from free ones. All other
ids (goals, questions) come from the server.

**Size limits.** A request body may be at most 64 KiB. The limit applies when
a handler reads the body (every endpoint with a request body below); a
larger one answers `413`. A request whose body is never read, such as a GET
or `DELETE /api/session`, is not rejected for its size. Field limits are
listed with each endpoint.

**Order of checks.** Routing (`404`, `405`), CSRF on writes (`403`), a
session (a read without one answers `404`), the body's schema (`413`, `400`,
`422`), then inside the transaction ownership of the assessment (`404`),
state (`409 invalid_state`), revision (`409 stale_revision`) and last the
domain rules (`422`, `409`). Answers and decisions carry no revision; their
question or goal is checked after the state and before the domain rules
(`404` if it is not part of the assessment). The first failure is reported,
so a stale revision with a blank prompt answers `422`, and an unknown
question or goal id in the wrong state answers `409 invalid_state`.

**Errors.** Every error under `/api` has this body:

```json
{"code": "validation_error", "message": "Use 1 or more.", "field": "questions.0.lineStart"}
```

The codes and when they occur:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` | The body is not valid JSON. |
| 403 | `csrf_failed` | A write without a live session or without the matching `X-CSRF-Token`; also a create or Start over whose session was deleted while the request ran. |
| 404 | `not_found` | Unknown path, a path id that is not a UUID, a resource that does not exist or belongs to another session, or a read without a session. |
| 405 | `method_not_allowed` | The path exists but not for this method. The `Allow` header lists the methods. |
| 409 | `invalid_state` | The assessment's state does not allow the request. |
| 409 | `stale_revision` | The request's `revision` is not the stored one. |
| 409 | `assessment_exists` | The session already has an assessment with another id. |
| 409 | `unanswered_questions` | Completion without `confirmSkipped: true` while questions have no answer. |
| 413 | `request_entity_too_large` | The handler read a body larger than 64 KiB. |
| 422 | `validation_error` | A field breaks a schema or domain rule; see `field`. |
| 500 | `internal_error` | An unexpected error. Details are logged on the server only. |
| 503 | `busy` | SQLite reported a busy or locked database. SQLite waits for a lock up to its busy timeout (5 s by default) before it gives up; the API maps that error and does not time anything itself. Retry. |

`field` appears only on `validation_error`. It is the dotted path of the
first invalid value in the request body, with list indexes counted from 0
(`goals.1.text`), and is absent when the body as a whole has the wrong shape
(for example a JSON array). Only the first problem is reported, and the
submitted value is never echoed. Schema problems carry these messages;
domain rules add their own, listed with each endpoint.

| Problem | `message` |
| --- | --- |
| Field missing | `This field is required.` |
| Unknown field | `This field is not allowed.` |
| Empty string | `Enter some text.` |
| String too long | `Use at most N characters.` |
| Too few or too many items | `Add at least N questions.`, `Keep at most N goals.` (the noun follows the field) |
| Number too small | `Use N or more.` |
| Not an integer (null, text, fraction) | `Enter a whole number.` |
| Value not among the allowed ones | `Choose one of the allowed values.` |
| Only whitespace | `Enter some text, not only spaces.` |
| Source text over 32 KiB | `Keep the source text within 32 KiB.` |
| Any other wrong type, such as a malformed UUID | `This value has the wrong type.` |
| Anything else | `This value is not valid.` |

## Typical flow

One complete assessment, in order:

1. `GET /api/session`: sets the cookie, returns `csrfToken` and
   `assessment: null`. No assessment.
2. `GET /api/example`: the built-in example as a setup. No assessment.
3. `PUT /api/assessments/{id}`: create from the example or your own setup.
   State `setup`, revision 1.
4. Optional `PUT /api/assessments/{id}/setup`: replace the setup. State
   `setup`, revision 2 (each edit adds one).
5. `POST /api/assessments/{id}/drafts`: proposed questions, not stored.
   Unchanged.
6. `PUT /api/assessments/{id}/interview`: approve 3 to 5 questions. State
   `interview`, revision + 1.
7. `PUT /api/assessments/{id}/answers/{questionId}` for each question:
   answer or skip. Unchanged.
8. `PUT /api/assessments/{id}/completion`: end the interview. State
   `review`, revision + 1.
9. `GET /api/assessments/{id}/report`: goals with questions, answers,
   coverage and decisions. Unchanged.
10. `PUT /api/assessments/{id}/reviews/{goalId}` for each goal: record a
    decision. Unchanged.
11. Optional `DELETE /api/session`: delete everything. No session; the next
    `GET /api/session` starts a new one.

## Reference

The endpoints in flow order. "State" is the assessment state in which the
request is allowed; outside it the answer is `409 invalid_state`. The common
errors from [Conventions](#conventions) (`400`, `403`, `413`, `422` for
malformed bodies, `503`) are not repeated.

### Health

`GET /api/health`

Reports that the API is running. No session needed.

Response `200`: `{"status": "ok"}`.

### Session

`GET /api/session`

Returns the CSRF token and the session's assessment, creating the session
(and setting the cookie) when the request has none. Later calls return the
same token and set no cookie.

Response `200`:

| Field | Type | Notes |
| --- | --- | --- |
| `csrfToken` | string | Send as `X-CSRF-Token` on writes. |
| `assessment` | object or null | `{id, state, revision}` of the session's assessment. |

### Example

`GET /api/example`

Returns the built-in example in the shape of a create request. No session
needed.

Response `200`: `{title, sourceFilename, sourceText, goals: [{text}]}`.
Drafts are `offline` only for an assessment whose title, file name and goal
texts (in order) equal these, and whose source text equals this one after
CRLF and CR line endings are turned into LF.

### Create the assessment

`PUT /api/assessments/{id}`

Creates the session's assessment with the client-chosen `id`, or returns it
again on a replay. State: none yet.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `title` | string | 1 to 120 characters, not only whitespace. |
| `sourceFilename` | string | 1 to 120 characters, not only whitespace. |
| `sourceText` | string | At least 1 character, not only whitespace, at most 32 KiB as UTF-8. |
| `goals` | array | 1 to 3 items. |
| `goals[].text` | string | 1 to 250 characters, not only whitespace. |

Response `201` on create, `200` on a replay: the full assessment, as for
[Read the assessment](#read-the-assessment), with `state: "setup"`,
`revision: 1`, goals at positions 1..n and empty `questions` and `answers`.
A replay (same id, same session) returns what is stored now, in any state,
whatever the body says; the body must still be valid.

Errors: `404 not_found` if the id belongs to another session;
`409 assessment_exists` if this session already has an assessment with
another id; `403 csrf_failed` if the session was deleted meanwhile.

### Read the assessment

`GET /api/assessments/{id}`

Returns the full assessment. State: any.

Response `200`:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | UUID | |
| `title`, `sourceFilename`, `sourceText` | string | |
| `state` | string | `setup`, `interview` or `review`. |
| `revision` | integer | |
| `createdAt` | timestamp | |
| `goals` | array | `{id, position, text}` in position order. |
| `questions` | array | `{id, position, goalId, factor, prompt, lineStart, lineEnd}` in position order; empty before approval. |
| `answers` | array | `{questionId, status, text, answeredAt}` in question order. |

Errors: `404 not_found`.

### Edit the setup

`PUT /api/assessments/{id}/setup`

Replaces title, file name, source text and all goals. State: `setup`.

Request body: the fields of [Create the assessment](#create-the-assessment)
plus `revision` (integer, required).

Response `200`: the full assessment with `revision` increased by one. The
goals get new ids, so drafts made before the edit no longer apply.

Errors: `404 not_found`, `409 invalid_state`, `409 stale_revision`.

### Draft questions

`POST /api/assessments/{id}/drafts`

Proposes questions without storing anything. State: `setup`.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `revision` | integer | The current revision. |
| `mode` | string | Must be `"offline"`. Any other value answers `422`. |

Response `200`:

| Field | Type | Notes |
| --- | --- | --- |
| `mode` | string | `offline` when the assessment is exactly the built-in example (title, file name, source text with any line endings, and goal texts in order); otherwise `manual`. |
| `questions` | array | For `offline`, the three ready-made questions as `{goalId, factor, prompt, lineStart, lineEnd}`; for `manual`, empty. |

There is no live question generation; for anything but the example the
client must write the questions.

Errors: `404 not_found`, `409 invalid_state`, `409 stale_revision`.

### Approve the question set

`PUT /api/assessments/{id}/interview`

Stores the questions and starts the interview, atomically. State: `setup`.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `revision` | integer | The current revision. |
| `questions` | array | 3 to 5 items. |
| `questions[].goalId` | UUID | One of this assessment's goals. |
| `questions[].factor` | string | `knowledge`, `application` or `self_evaluation`. |
| `questions[].prompt` | string | 1 to 500 characters, not only whitespace. |
| `questions[].lineStart` | integer | At least 1. |
| `questions[].lineEnd` | integer | At least `lineStart` and at most the number of source lines. |

The set as a whole must cover every goal with at least one question. Source
lines are counted after turning CRLF and CR into LF; a final newline does not
add a line.

The checks run in the order given under [Conventions](#conventions): the
body's schema first (a blank prompt answers `422` even with a stale
revision), then ownership of the assessment, state and the revision, and
only then the domain
rules on the set (goal ownership, line range, coverage of every goal). Drafts
made for an older setup, whose goal ids a setup edit has replaced, therefore
answer `stale_revision`, not a goal error.

Response `200`: `{state: "interview", revision, questions}`, with the stored
questions (new ids, positions 1..n in request order) as in
[Read the assessment](#read-the-assessment).

Errors: `404 not_found`, `409 invalid_state`, `409 stale_revision`, and
`422 validation_error` with these fields and messages:

| `field` | `message` |
| --- | --- |
| `questions` | `Add at least 3 questions.`, `Keep at most 5 questions.` or `Every goal needs at least one question.` |
| `questions.N.goalId` | `The goal does not belong to this assessment.` or `This value has the wrong type.` |
| `questions.N.factor` | `Choose one of the allowed values.` |
| `questions.N.prompt` | `Enter some text.`, `Enter some text, not only spaces.` or `Use at most 500 characters.` |
| `questions.N.lineStart` | `Use 1 or more.` or `Enter a whole number.` |
| `questions.N.lineEnd` | `Use 1 or more.`, `Enter a whole number.`, `The range must not end before it starts.` or `The range goes beyond the source.` |

### Save an answer

`PUT /api/assessments/{id}/answers/{questionId}`

Stores or replaces the answer to one question. State: `interview`. There is
no revision; the last write wins.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `status` | string | `answered` or `skipped`. |
| `text` | string | Required, at most 4000 characters. Not only whitespace when `answered`; exactly `""` when `skipped`. |

Response `200`: `{questionId, status, text, answeredAt}`.

Errors, in the order checked after the body's schema: `404 not_found` for an
assessment that is missing or not the session's; `409 invalid_state` before
approval or after completion (answers can no longer change), even if the
question id is unknown; `404 not_found` for a question that is not part of
the assessment; `422` on `text` with `An answer must not be blank.` or
`A skipped question carries no text.`

### Complete the interview

`PUT /api/assessments/{id}/completion`

Ends the interview and opens the review. State: `interview`.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `revision` | integer | The current revision. |
| `confirmSkipped` | boolean | `true` records every unanswered question as skipped. |

Response `200`: `{state: "review", revision}`.

Errors: `404 not_found`, `409 invalid_state`, `409 stale_revision`,
`409 unanswered_questions` when questions have no answer and
`confirmSkipped` is `false`; the message gives their number and nothing
changes.

### Read the report

`GET /api/assessments/{id}/report`

Returns every goal with its questions, the original answers, coverage and
decision. State: `review`.

Response `200`:

| Field | Type | Notes |
| --- | --- | --- |
| `assessment` | object | `{id, title, sourceFilename, sourceText, state, revision}`: UUID, four strings, integer. |
| `goals` | array | In position order. |
| `goals[].id` | UUID | |
| `goals[].position` | integer | From 1. |
| `goals[].text` | string | |
| `goals[].questions` | array | The goal's questions in position order: `{id, position, factor, prompt, lineStart, lineEnd, answer}`. `factor` is `knowledge`, `application` or `self_evaluation`; `answer` is `{status, text, answeredAt}` or `null`, with `status` `answered` or `skipped`. |
| `goals[].coverage` | array | One `{questionId, factor, status}` per question of the goal. `factor` as above; `status` is `answered`, `skipped` or `null` (no answer; completion records every unanswered question as skipped, so the report, which needs the `review` state, does not contain `null` today). Ordered by factor (`knowledge`, then `application`, then `self_evaluation`), and by question position within one factor. |
| `goals[].review` | object | `{decision, note, citedQuestionIds, decidedAt}`: `decision` is `sufficient`, `follow_up` or `pending`; `note` a string; `citedQuestionIds` UUIDs in question order; `decidedAt` a timestamp or `null`. Without a decision: `pending`, empty note and citations, `decidedAt: null`. |

Errors: `404 not_found`, `409 invalid_state`.

### Record a decision

`PUT /api/assessments/{id}/reviews/{goalId}`

Replaces the goal's decision and citations in one step. State: `review`.
There is no revision; the last write wins. A rejected request leaves the
previous decision as it was.

Request body:

| Field | Type | Constraints |
| --- | --- | --- |
| `decision` | string | `sufficient` or `follow_up`. |
| `note` | string | Optional, default `""`, at most 1000 characters. Required (not only whitespace) for `follow_up`. |
| `citedQuestionIds` | array of UUID | Each id at most once, each a question of this goal. `sufficient` must cite at least one answered question; `follow_up` must cite at least one question, answered or skipped. |

After the schema checks (an unknown `decision` answers
`Choose one of the allowed values.`), the domain checks run in this order,
and the first failure is reported:

| `field` | `message` |
| --- | --- |
| `decision` | `Decide sufficient or follow_up.` (for `pending`) |
| `citedQuestionIds` | `Cite each question at most once.` |
| `citedQuestionIds` | `Cite only questions of this goal.` |
| `citedQuestionIds` | `A sufficient decision must cite an answered question.` |
| `citedQuestionIds` | `A follow-up decision must cite a question.` |
| `note` | `A follow-up decision needs a note.` |

Response `200`: `{decision, note, citedQuestionIds, decidedAt, goalId}`.

Errors, in the order checked after the body's schema: `404 not_found` for an
assessment that is missing or not the session's; `409 invalid_state` outside
the review, even if the goal id is unknown; `404 not_found` for a goal that
is not part of the assessment; the domain `422`s above.

### Start over

`DELETE /api/session`

Deletes the session and everything it owns. State: any.

Response `204` with no body. The cookie is left as it is: it now names no
session, so the next `GET /api/session` starts a new one and replaces it.

Errors: `403 csrf_failed`, also when the session was already deleted (for
example by a second tab).

## A worked example with `curl`

[api-example.md](api-example.md) walks through one assessment with `curl`,
from a new session to a saved decision, with the responses recorded from a
real run.
