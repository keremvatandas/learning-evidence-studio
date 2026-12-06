# Architecture

How Learning Evidence Studio is built and why. Read the [README](../README.md)
first; the HTTP conventions are in [api.md](api.md), the endpoints in the
generated [reference](api.md#the-reference).

## Overview

A React single-page app talks to a Flask JSON API that keeps everything in
one SQLite file. In the container Flask also serves the built UI, so there is
one origin; in development Vite serves the UI and proxies `/api` to Flask.
The server owns the assessment and its state. The browser holds only what is
being edited and which step the person at the device has entered.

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
  participant Shell as App / useSessionLifecycle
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
  R->>R: csrf_matches, _parse(InterviewIn)
  rect rgba(128, 128, 128, 0.15)
    Note over R,DB: business transaction
    R->>DB: write_transaction(): BEGIN IMMEDIATE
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
handler runs. It parses the body, opens one write transaction and hands its
connection to the use case, which checks ownership and state, then the
revision, leaves the domain rules to pure modules, and changes the state
only through a conditional `UPDATE`. Every request routed to a handler in
`routes.py` gets the same session read first, and a handler opens at most
one business transaction; use cases never open a top-level one. The rest
differs between requests: drafting runs in a read transaction, answers and
decisions carry no revision, and `DELETE /session` reads no body. The client
never sets the state: the shell merges the response, and the handoff screen
appears because the server's state now differs from the step the person at
the device entered.

## Backend modules

| Module | Responsibility |
| --- | --- |
| `app.py` | Application factory: configuration, size limit, security headers, the built UI. |
| `routes.py` | The fourteen handlers and the session and CSRF hook. |
| `openapi.py` | The OpenAPI document built from the handlers and models; Swagger UI and its CSP. |
| `error_handlers.py` | JSON error bodies, including `503 busy`. |
| `errors.py` | `ApiError`, the expected failure every layer raises. |
| `db.py` | Engine, SQLite settings, `read_transaction()` and `write_transaction()`. |
| `tables.py` | Tables in SQLAlchemy Core. |
| `schemas.py` | Pydantic request and response models. |
| `session.py` | Anonymous sessions and the CSRF comparison. |
| `assessments.py`, `questions.py`, `interview.py`, `report.py` | Use cases. |
| `lifecycle.py` | What each state allows, and the two transitions. |
| `rules.py` | Domain rules for question sets, answers and decisions. |
| `examples.py` | The built-in example and its ready-made questions: they fit only its title, file and source, and go to each goal whose text is unchanged. |

Dependencies run one way: routes call use cases, use cases call the pure
modules. Only `app.py`, `db.py`, `error_handlers.py`, `openapi.py` and
`routes.py` import Flask. `rules.py`, `lifecycle.py`, `examples.py` and
`errors.py` import neither Flask nor SQLAlchemy; a test in
`backend/tests/test_rules.py` imports them in a fresh interpreter to enforce
that.

## Data model

```mermaid
erDiagram
  session ||--o| assessment : owns
  assessment ||--|{ goal : has
  assessment ||--o{ question : has
  goal ||--o{ question : "asked about"
  question ||--o| answer : has
  goal ||--o| review : has
  review ||--o{ review_citation : cites
  question ||--o{ review_citation : "cited by"
```

The assessment id comes from the client. A goal without a `review` row is
pending. Every foreign key cascades on delete (SQLite's `foreign_keys` is
switched on), so deleting a session removes everything it owns.

Not stored on the server: question drafts (drafting is read-only), the raw
session token (only its SHA-256 hash), and the step entered on the device
(browser local storage). Tables are created at start-up; there are no
migrations.

## Lifecycle

`lifecycle.py` holds one table of the actions each state allows (`setup`:
create, read, edit, draft, approve; `interview`: read, answer, complete;
`review`: read, report, review) and the two transitions: approving moves to
`interview` and completing to `review`. There is no way back, and Start over
deletes the assessment in any state. Every assessment use case except create
loads the assessment through `load_assessment()`, which calls `require()`,
so an action the state does not allow answers `409 invalid_state`. The
reference's "Allowed in state" lines are computed from the same table.

The UI derives the step and the role from the state (the student in
`interview`, the teacher otherwise). A handoff screen shows while the state
is past `setup` and differs from the step entered on the device; there the
role band names the person still holding the device and Start over is
hidden.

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
concurrent create wins the unique constraint, the request is answered as if
it had come second.

**Answers and decisions** need no revision because each concerns one
question or goal, and the state check stops them once the interview is
complete or before review starts. A decision and its citations are replaced
in one transaction, so concurrent decisions never mix.

## Security model

**Session.** `GET /api/session` creates a session on the first visit. The
random token goes into the `studio_session` cookie (`HttpOnly`,
`SameSite=Strict`, no expiry, `Secure` when configured); only its hash is
stored.

**CSRF.** Every request that matches an API route with a method other than
GET, HEAD or OPTIONS must send the `csrfToken` from the body of
`GET /api/session` in `X-CSRF-Token`.
Routing comes first, so an unknown path or wrong method answers `404` or
`405` without a token.

**Ownership.** Every read or write of an assessment filters on the caller's
session, and goals, questions and reviews are reached through it, so a
foreign id answers `404` like a missing one. Create is the exception: an id
held by another session answers `404` while a free one is created (or
answers `409 assessment_exists`), so a create reveals whether an id exists.
That is acceptable only because ids are random UUIDs that cannot be
guessed.

**Input.** Request models reject unknown fields, so a client cannot set a
`state`; errors never echo the submitted value. Size limits are in
[api.md](api.md#conventions).

**Headers** on every response (the Swagger UI routes set their own
`Content-Security-Policy`, see [Testing and delivery](#testing-and-delivery)):

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |

With Compose the container runs as an unprivileged user on a read-only root
filesystem, with a writable `/data` volume and a tmpfs `/tmp`, without
capabilities, published on `127.0.0.1` only.

**Not provided.** No accounts or authentication: whoever holds the browser
has full access, both roles included, and the handoff is a reminder, not
access control. No rate limits, no expiry, and plain HTTP; HTTPS must be
terminated in front, with the cookie then marked `Secure`.

## Frontend structure

React with no router and no state library.

| Piece | Owns | Rule it protects |
| --- | --- | --- |
| `api.ts` | Every `fetch`, the CSRF token, a 15-second timeout | Nothing else talks to the server. Session loads are serialised across tabs with a Web Lock, so two first visits cannot create two sessions whose cookie and token disagree. |
| `useSessionLifecycle` | The assessment, the example, the entered step, the conflict notice, writes in flight, Start over | A `transition()` callback created before the last reload (in place or full) is not applied, and a transition applied while a load is under way makes that load's result stale. A `409` `stale_revision`, `invalid_state` or `assessment_exists` reloads in place, and views that stay mounted keep their unsaved input; `403 csrf_failed` (session reset elsewhere) reloads everything. Start over is disabled while a write or a shell load is pending (`ReportView`'s own load does not count) and after a failed in-place load. |
| `useAction`, `ActionHostContext` | Pending and error state of user actions | Conflicts go to the shell before a view shows them. Loads do not go through it: the shell's loads live in `useSessionLifecycle`, and `ReportView` loads the report in its own effect with its own retry. |
| `App.tsx` | The view for the state, question drafts | Drafts apply only to the assessment id and revision they were made for. |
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
all three browsers and fails on any policy violation. "Try it out" sends
`GET /session` under the app's Web Lock, so the docs and the app cannot each
create a session; a second Playwright test overlaps the two.

## Decisions and trade-offs

| Decision | Reason | Cost |
| --- | --- | --- |
| SQLAlchemy Core, no ORM | Each statement, lock and conditional update is visible in the use case. | Rows are mapped to Pydantic models by hand. |
| One gunicorn worker with 8 threads | Enough for a supervised single-device session; SQLite serialises writers across processes anyway, so more workers add no write throughput. | No parallelism across CPU cores. |
| Client-generated ids, `PUT` for create | A retried create cannot make a second assessment. | The client keeps the id and must tell a replay from a change made elsewhere. |
| Revision only on writes that depend on what the client saw | Setup edits and transitions cannot apply to an outdated picture. | Answers and decisions are last-write-wins between tabs. |
| No router or state library | The view follows from the server's state and the entered step. | The URL is always `/`; no deep links, and Back does not move between steps. |
| Question drafts kept in the browser | Nothing is stored that the teacher has not approved. | Edits are lost on a reload before approval (see the README's limits). |
| OpenAPI 3.0.3, generated from the code | Schemas follow the models and every route needs an `@operation`, so the reference changes with the handlers; the Swagger UI that `swagger-ui-bundle` ships (4.15.5) reads only 3.0. | Pydantic's JSON Schema is rewritten into the 3.0 dialect. Statuses, error codes and the rules JSON Schema cannot express are written by hand next to each handler. Moving to 3.1 means serving Swagger UI 5. |

## Known limits

Product limits are in the README under
[Limits of this prototype](../README.md#limits-of-this-prototype). The
architectural ones:

- One SQLite file and one process. Code written for other databases
  (`REPEATABLE READ` reads, the create fallback) has never run against one.
- No schema migrations.
- Server-side data never expires; it goes only through Start over or by
  removing the volume.
- Session loading needs Web Locks, so a secure context (HTTPS, or
  `localhost` / `127.0.0.1`; not `0.0.0.0` or a LAN address over HTTP). The
  error names the `localhost` address of the same port.
