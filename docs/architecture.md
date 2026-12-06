# Architecture

How Learning Evidence Studio is built and why. Read the [README](../README.md)
first; the HTTP conventions are in [api.md](api.md), the endpoints in the
generated [reference](api.md#the-reference).

## Overview

A React single-page app talks to a Flask JSON API that keeps everything in
one SQLite file. In the container Flask also serves the built UI, so there is
one origin; in development Vite serves the UI and proxies `/api` to Flask.
Each assessment belongs to one teacher account. The server owns the
assessment state. The browser holds unsaved edits and which step the person
at the device has entered.

```mermaid
flowchart LR
  browser["Browser<br/>React SPA"]
  subgraph container["One container: gunicorn, 1 process, 8 threads"]
    flask["Flask app<br/>/api/* and the built UI"]
    db[("SQLite file<br/>/data/studio.db")]
  end
  browser -- "JSON over HTTP, session cookie,<br/>X-CSRF-Token on writes" --> flask
  flask -- "SQLAlchemy Core" --> db
```

## One request, end to end

Approving the question set
(`PUT /api/assessments/{assessmentId}/interview`):

```mermaid
sequenceDiagram
  participant QR as QuestionReview
  participant Shell as Workspace / useSessionLifecycle
  participant API as api.ts
  participant R as routes.py
  participant UC as questions.py / assessments.py
  participant P as rules.py / lifecycle.py
  participant DB as SQLite
  QR->>Shell: useAction run(): beginWrite()
  QR->>API: approveQuestions(id, revision, questions)
  API->>R: PUT /api/assessments/{assessmentId}/interview
  Note over R,DB: session check: its own read transaction
  R->>DB: _load_session(): BEGIN … COMMIT
  R->>R: csrf_matches, _teacher_id(), _parse(InterviewIn)
  rect rgba(128, 128, 128, 0.15)
    Note over R,DB: business transaction
    R->>DB: BEGIN IMMEDIATE, recheck session
    R->>UC: approve_questions(conn, ...)
    UC->>DB: load_assessment(lock=True)
    UC->>P: require(state, APPROVE)
    UC->>UC: check_revision(row, revision)
    UC->>P: validate_question_set(...)
    UC->>DB: advance(): UPDATE ... WHERE revision AND state
    UC->>DB: INSERT question rows
    R->>DB: COMMIT
  end
  R-->>API: 200 {state, revision, questions}
  API-->>QR: InterviewStarted
  QR->>Shell: transition(startInterview)
  Shell->>Shell: state "interview" ≠ entered "setup": handoff
```

For this request, the `_load_session()` hook reads the session in its own
read transaction, which commits; then it compares the CSRF header; then the
handler runs. It requires a signed-in teacher and parses the body. The
write transaction rechecks the session before the use case checks ownership,
state, revision and domain rules. The state changes through a conditional
`UPDATE`. Drafting rechecks the session in a read transaction. Answers and
decisions carry no revision. The shell merges the server's response and
shows a handoff when the assessment moves past the step entered on the device.

## Backend modules

| Module | Responsibility |
| --- | --- |
| `app.py` | Application factory: configuration, size limit, security headers, the built UI. |
| `routes.py` | HTTP handlers and session, CSRF and signed-in checks. |
| `openapi.py` | The OpenAPI document built from the handlers and models; Swagger UI and its CSP. |
| `error_handlers.py` | JSON error bodies, including `503 busy`. |
| `errors.py` | `ApiError`, the expected failure every layer raises. |
| `db.py` | Engine, SQLite settings, schema version and transaction boundaries. |
| `tables.py` | Tables in SQLAlchemy Core. |
| `schemas.py` | Pydantic request and response models. |
| `session.py` | Session creation, replacement, revocation and CSRF comparison. |
| `accounts.py` | Account registration, scrypt password verification and password resets. |
| `throttle.py` | In-memory failed sign-in limit. |
| `cli.py` | The operator's `reset-password` command. |
| `assessments.py`, `questions.py`, `interview.py`, `report.py` | Use cases. |
| `lifecycle.py` | What each state allows, and the two transitions. |
| `rules.py` | Domain rules for question sets, answers and decisions. |
| `examples.py` | The built-in example and its ready-made questions: they fit only its title, file and source, and go to each goal whose text is unchanged. |
| `ai_questions.py` | Server-side OpenAI Chat Completions and Anthropic Messages requests, rate limits and validation for model-generated questions. |
| `ai_settings.py` | Per-teacher provider settings and AES-GCM encryption of API keys. |
| `student.py` | One-use sign-in codes and assessment-scoped student sessions. |

Dependencies run one way: routes call use cases, use cases call the pure
modules. Only `app.py`, `cli.py`, `db.py`, `error_handlers.py`, `openapi.py` and
`routes.py` import Flask. `rules.py`, `lifecycle.py`, `examples.py` and
`errors.py` import neither Flask nor SQLAlchemy; a test in
`backend/tests/test_rules.py` imports them in a fresh interpreter to enforce
that.

## Data model

```mermaid
erDiagram
  teacher |o--o{ session : "signs in with"
  teacher ||--o{ assessment : owns
  assessment ||--o| assessment_copy : tracks
  teacher ||--o| teacher_ai_settings : configures
  assessment ||--o| student_access : opens
  student_access ||--o| student_session : authorizes
  session ||--o| student_session : scopes
  assessment ||--|{ goal : has
  assessment ||--o{ question : has
  goal ||--o{ question : "asked about"
  question ||--o| answer : has
  goal ||--o| review : has
  review ||--o{ review_citation : cites
  question ||--o{ review_citation : "cited by"
```

A session starts anonymously and carries a teacher id after sign-in. The
client generates the assessment id. A goal without a `review` row is pending.
Foreign keys cascade, so deleting an assessment removes its goals, questions,
answers and reviews. Sign-out deletes the session and leaves the assessment
with the teacher account.

Not stored on the server: question drafts (drafting is read-only), the raw
session token (only its SHA-256 hash), the password (only its scrypt hash),
and the step entered on the device (browser local storage). The app creates
tables at start-up and records schema version `2`. It refuses to open a
database with an older or unknown version and leaves it intact.

## Lifecycle

`lifecycle.py` holds one table of the actions each state allows (`setup`:
create, read, edit, draft, approve; `interview`: read, answer, complete;
`review`: read, report, review) and the two transitions: approving moves to
`interview` and completing to `review`. The dashboard can delete an
assessment in any state. Use cases that act on an assessment lifecycle
loads the assessment through `load_assessment()`, which calls `require()`,
so an action the state does not allow answers `409 invalid_state`. The
reference's "Allowed in state" lines are computed from the same table.

The UI derives the step and the role from the state (the student in
`interview`, the teacher otherwise). A handoff screen shows while the state
is past `setup` and differs from the step entered on the device; there the
role band names the person still holding the device. The dashboard link
appears on teacher screens.

## Consistency and concurrency

**Transactions.** SQLAlchemy opens SQLite writes with `BEGIN IMMEDIATE` and
reads with `BEGIN`, in WAL mode. A write takes the single write lock before
its first read, so its checks and its changes cannot interleave with another
write, and a read sees one snapshot. SQLite waits for a lock up to its busy
timeout (5 s by default) and then fails with a busy or locked error, which
the API maps to `503 busy` without timing anything itself.

**Revision and conditional update.** The revision rules and the order of
checks are in [api.md](api.md#conventions). The use case first compares the
revision in Python with the row it loaded, because a value such as `2**63`
cannot be bound as a SQLite integer; it then answers `stale_revision`
instead of a server error. Setup edits and transitions then update
`WHERE id AND revision AND state`, so the update stays correct even where no
write lock is held up front.

**Idempotent create.** The client generates the id once per setup form and
creates with `PUT`, so a retry after a lost response returns the stored
record instead of making a second one. The insert runs in a savepoint: if a
concurrent create wins the primary key, the request is answered as if
it had come second.

**Answers and decisions** need no revision because each concerns one
question or goal, and the state check stops them once the interview is
complete or before review starts. A decision and its citations are replaced
in one transaction, so concurrent decisions never mix.

**Live drafts.** The server takes an authorised snapshot of the setup, calls
the configured provider outside the database transaction and checks the
session, state and revision again before returning the result. Provider output
must pass the same question-set rules as teacher approval. Draft generation
leaves the assessment untouched.

## Security model

**Session.** `GET /api/session` creates an anonymous session on the first visit.
The random token goes into the `studio_session` cookie (`HttpOnly`,
`SameSite=Strict`, `Secure` when configured). Registration and sign-in replace
the session with one that carries the teacher and issue new cookie and CSRF
tokens. Sign-out and password resets revoke session records. Anonymous
sessions expire after 30 minutes. Signed-in sessions expire after eight hours.

**Accounts.** The app stores email addresses in lowercase. It checks a hash
for both a wrong password and an unknown email, and returns the same `401`.
After five failed sign-ins for an email within 15 minutes, the process returns
`429` for that address until the oldest failure ages out. The operator
provisions teachers with `create-teacher`. Public registration is disabled
by default. When enabled, it reports email reuse with `409 email_taken`.

**CSRF.** Every request that matches an API route with a method other than
GET, HEAD or OPTIONS must send the `csrfToken` from the body of
`GET /api/session` in `X-CSRF-Token`.
Routing comes first, so an unknown path or wrong method answers `404` or
`405` without a token.

**Ownership.** Assessments belong to the signed-in teacher. Goals, questions
and reviews are reached through that assessment. A foreign id returns the
same `404` as a missing id. Create checks id availability and requires a
random client-generated UUID.

**Input.** Request models reject unknown fields, so a client cannot set a
`state`; errors never echo the submitted value. Size limits are in
[api.md](api.md#conventions).

**AI provider.** A teacher starts generation explicitly. Personal settings
use the provider's official endpoint with that teacher's encrypted key.
The operator can provide a server-wide fallback. The upstream request contains the numbered
submission text and learning goals. The adapter sends a single JSON request,
follows no redirects, limits response size and hides provider error details
from both API responses and application logs. Teachers can test the saved
configuration with a synthetic assignment under the same provider limits.

**Student scope.** A code is stored as a hash and consumed within a write
transaction. The new session has no teacher id and names one assessment.
Student writes lock the assessment before checking the session binding.
Code issuance and supervised handoff use the same lock when revoking that
binding. Issuing and claiming codes are allowed only before the first answer
or skip is saved. A supervised handoff revokes separate access and returns
the saved answers. The teacher can copy the assignment into an independent
assessment by supplying a copy UUID. The stored source relationship lets a
retry return that copy without resetting its progress.

**Headers** on every response (the Swagger UI routes set their own
`Content-Security-Policy`, see [Testing and delivery](#testing-and-delivery)):

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Cache-Control` on the JSON API | `no-store` |

With Compose the container runs as an unprivileged user on a read-only root
filesystem, with a writable `/data` volume and a tmpfs `/tmp`, without
capabilities, published on `127.0.0.1` only.

During handoff, whoever holds the device has the signed-in teacher's access.
The server runs over HTTP by default. For HTTPS deployments, terminate TLS in
front of the app and mark the session cookie `Secure`.

## Frontend structure

React uses a history API router and component state.

| Piece | Owns | Rule it protects |
| --- | --- | --- |
| `api.ts` | `fetch`, CSRF token, 15-second timeout (30 seconds for AI drafting) | A Web Lock serialises session loads, account changes and dashboard loads across tabs. |
| `useSessionLifecycle` | Assessment, example, entered step, in-flight operations | `409 stale_revision` and `invalid_state` reload in place and preserve unsaved input in views that stay mounted. `403 csrf_failed` reloads the workspace from scratch. |
| `useAction`, `ActionHostContext` | Pending and error state of user actions | Conflicts go to the shell before a view shows them. Loads do not go through it: the shell's loads live in `useSessionLifecycle`, and `ReportView` loads the report in its own effect with its own retry. |
| `App.tsx`, `router.tsx` | Sign-in, dashboard and workspace addresses | In-app navigation and Back ask before leaving unsaved changes. |
| `Workspace.tsx` | The view for the assessment state and its question drafts | Drafts apply to one assessment id and revision. Creating an assessment replaces `/assessments/new` with the assessment address. |
| `features/auth`, `features/dashboard` | Account forms and assessment list | Sign-in stores the new session token. Delete asks first and names what is removed. |
| `enteredStorage.ts` | The step entered on this device, in local storage | A reload or a new tab shows the handoff again, within the limits the [README](../README.md#how-it-works) lists; every tab of the browser shares one record. |
| `features/setup`, `mergeSetup.ts` | The setup form and question review | A setup changed elsewhere is merged per field; a field changed differently on both sides waits for the teacher's choice instead of being saved over. |
| `features/interview`, `features/report` | One question at a time; the report and decisions | Views report results to the shell; they never set the state. |
| `useLeaveWarning`, `ViewHeading` | Leave prompts, the focused `h1` | Unsaved input asks before leaving; no new view appears without focus. |

`request()` maps failures this way:

- `fetch` rejects (no connection, or the timeout before a response):
  `ApiError(0, 'network_error')`.
- An error status: an `ApiError` with the server's `code`, `message` and
  `field`. If that body cannot be read or parsed, or lacks that shape, the
  failure is swallowed and the result is `ApiError(status,
  'unexpected_response')`.
- Reading the body of a successful response fails: the original error passes
  through.
- If the timeout has fired, both body cases become `network_error`.

## Testing and delivery

| Layer | Tool | What it checks |
| --- | --- | --- |
| Backend | pytest on a real temporary SQLite file | Every endpoint, the pure rules, and races between threads on one file. |
| Frontend | Vitest with Testing Library | `api.ts` against a mocked `fetch`; views and the shell against a mocked `api.ts`. |
| Browser | Playwright in Chromium, Firefox and WebKit | The whole flow through the real UI and API, print media and axe accessibility scans. |

`make check` is the single entry point (lint, type checks, unit tests,
build); `make e2e` runs the browser journey on fresh servers. CI runs both as
separate jobs on pushes to `main` and on pull requests; it does not build the
Docker image.

**API reference.** `openapi.py` builds the OpenAPI document once at start-up
from the pydantic models and each handler's docstring and `@operation`
metadata; the allowed states come from `lifecycle.py`. The metadata
(statuses and error codes) is written by hand, so tests hold it to the code:
`test_openapi.py` validates the document as OpenAPI 3.0 and compares the
committed `docs/openapi.json` with the generated one (`make openapi`
rewrites it); `test_openapi_contract.py` validates every response of a
journey through all operations against the document's own schemas, and
produces each declared error with a real request, `500 internal_error` and
`503 busy` by injecting a fault into the session lookup. Nothing checks
that every error an operation can answer is declared, or the prose rules.

Swagger UI at `/api/docs` comes from the `swagger-ui-bundle` package with a
page and initialiser of its own, because no inline script is allowed. Those
routes replace the app's CSP with one that adds two relaxations Swagger UI 4
needs in the browsers: `img-src data:` for the icons its stylesheet draws as
`data:` SVG images, and `style-src-attr 'unsafe-inline'` because WebKit
enforces the policy against the `style` attributes it renders. Inline
`<style>` and scripts stay blocked; a Playwright test renders the page in
all three browsers and fails on policy violations. "Try it out" sends session
loads and account changes under the app's Web Lock. A Playwright test overlaps
session loads from the docs and the app.

## Decisions and trade-offs

| Decision | Reason | Cost |
| --- | --- | --- |
| SQLAlchemy Core, no ORM | Each statement, lock and conditional update is visible in the use case. | Rows are mapped to Pydantic models by hand. |
| One gunicorn worker with 8 threads | Enough for a supervised single-device session; SQLite serialises writers across processes anyway, so more workers add no write throughput. | No parallelism across CPU cores. |
| Client-generated ids, `PUT` for create | A retried create cannot make a second assessment. | The client keeps the id and must tell a replay from a change made elsewhere. |
| Revision only on writes that depend on what the client saw | Setup edits and transitions cannot apply to an outdated picture. | Answers and decisions are last-write-wins between tabs. |
| History API router | Each assessment has an address and navigation shares a leave prompt. | Cancelling Back over unsaved changes restores the current page with a new history entry. |
| Session replacement on sign-in | The previous token cannot grant access to the teacher account. | Other tabs reload their session after a stale CSRF error. |
| Question drafts kept in the browser | Nothing is stored that the teacher has not approved. | Edits are lost on a reload before approval (see the README's limits). |
| OpenAPI 3.0.3, generated from the code | Schemas follow the models and every route needs an `@operation`, so the reference changes with the handlers; the Swagger UI that `swagger-ui-bundle` ships (4.15.5) reads only 3.0. | Pydantic's JSON Schema is rewritten into the 3.0 dialect. Statuses, error codes and the rules JSON Schema cannot express are written by hand next to each handler. Moving to 3.1 means serving Swagger UI 5. |

## Known limits

Product limits are in the README under
[Limits of this prototype](../README.md#limits-of-this-prototype). The
architectural ones:

- One SQLite file and one process. Code written for other databases
  (`REPEATABLE READ` reads, the create fallback) has never run against one.
- Schema changes require a fresh database. Start-up refuses older schemas.
- Assessment data has no automatic expiry.
- The sign-in limit is scoped to an email and process. Restarting clears it.
- Session loading needs Web Locks, so a secure context (HTTPS, or
  `localhost` / `127.0.0.1`; not `0.0.0.0` or a LAN address over HTTP). The
  error names the `localhost` address of the same port.
