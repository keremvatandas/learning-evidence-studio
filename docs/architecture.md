# Architecture

This document explains how Learning Evidence Studio is built and why. It
assumes you have read the [README](../README.md). The HTTP contract is in
[api.md](api.md).

## Overview

The app is a single-page React application and a Flask JSON API that stores
everything in one SQLite file. In the container, Flask also serves the built
UI, so the browser talks to one origin. During development Vite serves the UI
on port 5173 and proxies `/api` to Flask on port 8000
(`frontend/vite.config.ts`). The server owns the assessment and its state; the
browser holds only what is being edited and which step the person at the
device has entered.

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

Approving the question set is the request that starts the interview. It
touches every layer.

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
  API->>R: PUT /api/assessments/{id}/interview
  Note over R,DB: session check: its own read transaction
  R->>DB: _load_session(): read_transaction(), BEGIN … COMMIT
  R->>R: csrf_matches, _session_id, _parse(InterviewIn)
  rect rgba(128, 128, 128, 0.15)
    Note over R,DB: business transaction
    R->>DB: write_transaction(): BEGIN IMMEDIATE
    R->>UC: approve_questions(conn, ...)
    UC->>DB: load_assessment(lock=True)
    UC->>P: require(state, APPROVE)
    UC->>UC: check_revision(row, revision)
    UC->>P: validate_question_set(drafts, goal_ids, line_count)
    UC->>DB: advance(): UPDATE ... WHERE revision AND state
    UC->>DB: INSERT question rows
    R->>DB: COMMIT
  end
  R-->>API: 200 {state, revision, questions}
  API-->>QR: InterviewStarted
  QR->>Shell: onApproved = transition(startInterview)
  Shell->>Shell: state "interview" ≠ entered "setup": HandoffView
```

1. **Button.** "Approve and start interview" (disabled while
   `approvalBlockers()` finds a problem) calls `approve()`, which runs the
   request in `useAction().run()`; `beginWrite()` keeps Start over and Print
   disabled until it ends. `approveQuestions()` in `api.ts` sends
   `{revision, questions}` with `X-CSRF-Token` and a 15-second timeout.
2. **Route.** Flask routing comes first (`404`, `405`). The `_load_session()`
   hook loads the session in its own read transaction, which ends before the
   handler starts, and rejects a missing or wrong CSRF header with `403`.
   `put_interview()` takes the session id (`_session_id()`) and parses the
   body into `InterviewIn` (`_parse()`); a schema error such as a blank
   prompt answers `422` here, whatever the revision. Only then does it open
   the business transaction with `write_transaction()`.
3. **Use case.** `questions.approve_questions()` calls `load_assessment()`
   with `Action.APPROVE` and `lock=True`: the query filters on the session id
   (`404` otherwise) and `lifecycle.require()` answers `409 invalid_state`
   outside `setup`. Next `check_revision()` compares the revision with the
   locked row, and only then does `rules.validate_question_set()` check the
   set against the goal ids and `rules.line_count()` (see
   [api.md](api.md#approve-the-question-set)).
4. **Conditional state change.** `advance()` runs `UPDATE assessment SET
   state='interview', revision=revision+1 WHERE id=… AND revision=… AND
   state='setup'`; zero rows raises `409 stale_revision`. The questions are
   inserted with new ids and positions 1..n. Leaving the `with` block
   commits; any exception rolls everything back. The route serialises
   `InterviewOut`, and `_add_security_headers()` adds the headers listed
   under [Security model](#security-model).
5. **Back in the shell.** `onApproved` is `transition(startInterview)`: it is
   ignored if the shell reloaded meanwhile, otherwise it merges the response
   into the assessment. The state is now `interview` while `entered` is still
   `setup`, so `App` shows "Hand the device to the student". "Start
   interview" calls `enter('interview')`, which is also stored locally.

A `409` goes to `handleConflict()`, which reloads the assessment in place and
says why; a `422` naming a question field shows under it (`useFieldErrors()`).

## Backend modules

| Module | Responsibility |
| --- | --- |
| `app.py` | Application factory: configuration from `STUDIO_*` variables, request size limit, security headers, serving the built UI. |
| `routes.py` | The thirteen HTTP handlers and the session and CSRF hook that runs before them: parse, at most one read or write transaction per handler, serialise. |
| `error_handlers.py` | Turns `ApiError`, Werkzeug HTTP errors, SQLite busy errors and anything unexpected into JSON error bodies. |
| `errors.py` | `ApiError`, the expected-failure type every layer raises. |
| `db.py` | Engine set-up, SQLite pragmas and the two transaction entry points `read_transaction()` and `write_transaction()`. |
| `tables.py` | Table definitions in SQLAlchemy Core and a UTC datetime type. |
| `schemas.py` | Pydantic request and response models (camelCase JSON, strict input, unknown fields rejected) and the mapping of validation errors to plain messages. |
| `session.py` | Anonymous sessions: create, load by token hash, lock, delete, constant-time CSRF comparison. |
| `assessments.py` | Use cases create, read and edit setup, plus helpers the other use cases share: `load_assessment`, `check_revision`, `advance`. |
| `questions.py` | Use cases: draft questions (not stored) and approve the question set. |
| `interview.py` | Use cases: save an answer and complete the interview. |
| `report.py` | Use cases: build the report and save a decision with its citations. |
| `lifecycle.py` | States, actions, which actions each state allows, the two transitions. Pure. |
| `rules.py` | Domain rules: question set, answer and decision validation, line counting, coverage order. Pure. |
| `examples.py` | The built-in example and its ready-made questions. Pure. |

The dependency rule runs one way: thin routes call use cases, and use cases
call the pure modules.

- Only `app.py`, `db.py`, `error_handlers.py` and `routes.py` import Flask.
- SQLAlchemy is imported by `db.py`, `tables.py`, `session.py`,
  `error_handlers.py` (for its exception type) and the four use-case modules.
- `rules.py`, `lifecycle.py`, `examples.py` and `errors.py` import neither.
  `test_pure_modules_import_neither_flask_nor_the_database` in
  `backend/tests/test_rules.py` imports them in a fresh interpreter and fails
  if `flask` or `sqlalchemy` was loaded.
- `schemas.py` imports Pydantic and the pure modules only; no test enforces
  that.

Transaction boundaries are set in `routes.py`. The `_load_session()` hook
reads the session in its own short read transaction, which commits before
the handler runs. Each handler then opens at most one business transaction,
read or write (`/health` and `/example` open none), and passes its
`Connection` to the use case. Use cases never open or commit a top-level
transaction; the only nested one is the savepoint around the insert in
`create_assessment()`.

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

| Table | One row is |
| --- | --- |
| `session` | An anonymous browser session: SHA-256 hex of the cookie token as `id`, its CSRF token, `created_at`. |
| `assessment` | The session's single assessment (`session_id` is unique): title, file name, source text, `state`, `revision`, `created_at`. Its `id` comes from the client. |
| `goal` | A learning goal with its `position` (unique per assessment) and text. |
| `question` | An approved question: its goal, `position` (unique per assessment), factor, prompt and line range. |
| `answer` | The answer to one question (`question_id` is the key): `answered` with text or `skipped` with empty text, `answered_at`. |
| `review` | The teacher's decision on one goal (`goal_id` is the key): decision, note, `decided_at`. No row means pending. |
| `review_citation` | One question a review cites. |

Every foreign key is `ON DELETE CASCADE`, and `db.py` turns on
`PRAGMA foreign_keys` for SQLite. Deleting a session therefore removes its
assessment, goals, questions, answers, reviews and citations. Replacing the
goals during setup deletes the old goal rows, which is safe because no
question exists before approval.

Deliberately not stored:

- **Question drafts.** `POST .../drafts` runs in a read transaction and only
  returns proposals. Edits to them live in the browser until approval.
- **Raw session tokens.** Only the hash is stored; the CSRF token is stored
  as issued.
- **The entered step.** It lives in the browser's local storage (see
  [Frontend structure](#frontend-structure)).

Tables are created by `metadata.create_all()` at start-up. There is no
migration tool.

## Lifecycle

`lifecycle.py` is the single table of what each state allows.
`load_assessment()` checks it for every use case except create; a refused
action answers `409 invalid_state`.

| State | Allowed actions | Endpoints |
| --- | --- | --- |
| `setup` | create, read, edit, draft, approve | `PUT /assessments/{id}`, `GET /assessments/{id}`, `PUT .../setup`, `POST .../drafts`, `PUT .../interview` |
| `interview` | read, answer, complete | `GET /assessments/{id}`, `PUT .../answers/{questionId}`, `PUT .../completion` |
| `review` | read, report, review | `GET /assessments/{id}`, `GET .../report`, `PUT .../reviews/{goalId}` |

`Action.CREATE` is listed for `setup`, but `create_assessment()` does not
consult it: a replayed create returns the stored record in any state.

```mermaid
stateDiagram-v2
  [*] --> setup: create
  setup --> interview: approve
  interview --> review: complete
```

There is no way back. Start over (`DELETE /api/session`) deletes the
assessment in any state.

The UI derives from the server's state, not the other way round (`App.tsx`):

| Server state | Step | Role | Handoff shown while `entered` is |
| --- | --- | --- | --- |
| `setup` | 1 | Teacher | never |
| `interview` | 2 | Student | anything but `interview` |
| `review` | 3 | Teacher | anything but `review` |

On a handoff the role band still names the person who holds the device (the
role of `entered`), and Start over is hidden.

## Consistency and concurrency

**Transactions.** Every transaction is opened through `read_transaction()` or
`write_transaction()` in `db.py`; the session check and the business
transaction are separate (see [Backend modules](#backend-modules)). For
SQLite the driver's own transaction handling is switched off and SQLAlchemy
emits `BEGIN IMMEDIATE` for writes and `BEGIN` for reads; opening a
transaction any other way raises an error. `IMMEDIATE` takes SQLite's single
write lock before the first read, so a write's checks and its changes cannot
interleave with another write. WAL mode lets reads see one snapshot while a
write runs. SQLite itself waits for a lock for up to the busy timeout
(`PRAGMA busy_timeout`, 5000 ms by default, `SQLITE_BUSY_TIMEOUT_MS`) and then
fails with a busy or locked error; `error_handlers.py` maps those two SQLite
error codes to `503 busy` without measuring time itself. For other databases,
reads ask for `REPEATABLE READ`.

**Revision.** An integer, 1 after create, plus one on a setup edit, on
approval and on completion; drafts, answers and decisions leave it. Setup
edit, drafts, approval and completion carry the revision the client saw; a
different value answers `409 stale_revision` and changes nothing.

**Conditional update.** Setup edits and both transitions update the row
`WHERE id AND revision AND state`; zero rows answers `stale_revision`. Under
SQLite's write lock the row cannot change in between, but the condition
keeps the update correct where that lock does not exist.
`load_assessment(lock=True)` selects `FOR UPDATE`, a clause SQLAlchemy omits
on SQLite, where `BEGIN IMMEDIATE` already holds the lock.

**Check before binding.** `check_revision()` compares the client's revision
with the locked row in Python before any SQL uses it. A value such as `2**63`
cannot be bound as a SQLite integer; comparing first turns it into
`stale_revision` instead of a server error (`test_stale_edit_changes_nothing`,
`test_completion_with_an_out_of_range_revision_is_stale`).

**Order of checks.** Routing, the CSRF hook and the body's schema come
before the business transaction; inside it come ownership of the
assessment, state, the revision and last the domain rules
([api.md](api.md#conventions)). Answers and decisions carry no revision;
their question or goal is checked after the state, so in the wrong state an
unknown question or goal id answers `409 invalid_state`, not `404`. A stale
revision with a blank prompt answers `422`; drafts whose goal ids a setup
edit replaced answer `stale_revision`, not a goal error. Completion advances
first, then refuses unanswered questions without `confirmSkipped`; raising
rolls the transition back.

**Idempotent create.** The client generates the assessment id
(`crypto.randomUUID()` once per setup form) and creates with
`PUT /api/assessments/{id}`, so a retry after a lost response is safe. The
use case locks the session row first (`lock_session()`: `403 csrf_failed` if
Start over deleted it meanwhile). `_stored()` then returns the stored record
with `200` for the same id in the same session and answers as described
under [Ownership](#security-model) otherwise. The insert runs in a
savepoint; if a concurrent create committed first (possible without an
up-front write lock), the unique constraint fails, the stored state is read
again and the request is answered as if it had come second.

**Last write wins.** An answer replaces the previous answer to that question,
and a decision replaces the goal's previous decision and all its citations.
Neither carries a revision: each concerns one question or goal, and the state
check stops them once the interview is complete or before review starts. Each
runs inside one write transaction, so concurrent decisions store one whole
request, never a mix (see
`test_concurrent_reviews_of_one_goal_store_one_whole_request`). The report
reads each decision with its citations in one statement.

**Session deletion.** `DELETE /api/session` never clears the cookie, so a late
duplicate cannot expire a newer one; a gone session answers `csrf_failed`.

**What was exercised.** `backend/tests/test_concurrency.py` runs real races
on one SQLite file with threads and pause points in the use cases. The
PostgreSQL paths (`REPEATABLE READ` reads, the create fallback on the unique
constraint) have never run against PostgreSQL; the fallback is tested only
by simulating the missed row on SQLite.

## Security model

**Anonymous session.** `GET /api/session` creates a session on the first
visit: a 32-byte random token goes into the `studio_session` cookie, and only
its SHA-256 hash is stored. The cookie is `HttpOnly`, `SameSite=Strict`,
`Path=/`, has no expiry attribute, and is `Secure` when
`STUDIO_SESSION_COOKIE_SECURE=true` (default `false`). An unknown cookie
starts a new session.

**CSRF.** The response body of `GET /api/session` carries a CSRF token. The
check runs in the blueprint's `before_request` hook, so it applies to
requests that matched an API route: an unknown path answers `404` and a
wrong method `405` without a token. Every matched request with a method
other than GET, HEAD or OPTIONS must send the token in `X-CSRF-Token`;
`hmac.compare_digest` compares it. A missing session, missing header or
wrong token answers `403 csrf_failed`.

**Ownership.** Every read or write of an assessment filters on the caller's
session id; goals, questions and reviews are reached through it. There a
foreign id answers `404 not_found` like a missing one, as does a read
without a session. Create is the exception: in `_stored()` an id held by
another session answers `404`, a free one `201` (or `409 assessment_exists`
once the session has an assessment), so a create can tell whether an id is
taken. That is acceptable only because ids are random UUIDs
(`crypto.randomUUID()`) that cannot be guessed.

**Input.** A request body over 64 KiB answers `413` when the handler reads it
in `_parse()`; requests whose body is never read (GET and DELETE) are not
rejected for their size. Request models are strict and reject unknown
fields, so a client cannot send a `state`. Validation errors name the field
but never echo the submitted value, and `hide_parameters=True` keeps
submitted text out of database error messages and logs.

**Response headers** on every response:

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |

`index.html` is served with `Cache-Control: no-cache`; hashed files under
`/assets/` are cached for a year as immutable. `send_from_directory` refuses
paths that leave the build directory.

**Container.** The image runs as an unprivileged user (uid 10001, no login
shell) and contains only the runtime dependencies, the built UI and
`backend/studio`; `.dockerignore` is an allowlist. `compose.yaml` publishes
the port on `127.0.0.1` only, mounts the root filesystem read-only with a
tmpfs `/tmp`, drops all capabilities, sets `no-new-privileges` and keeps the
database in a named volume. gunicorn runs with `--no-control-socket`.

**What this model does not provide.** No accounts and no authentication:
whoever holds the browser with the cookie has full access to its
assessment, both roles included. The handoff screen is a reminder, not
access control. Nothing limits request rates, sessions never expire on the
server, and the container serves plain HTTP; HTTPS must be terminated in
front of it, and the cookie then marked `Secure`.

## Frontend structure

The frontend is React with no router and no state library; its only runtime
dependencies are `react` and `react-dom`.

**`api.ts`, the single gateway.** It is the only module that calls `fetch`.
It holds the CSRF token in a module variable set by `getSession()` and sends
it on every request with a method. `request()` gives every call a 15-second
timeout (`AbortSignal.timeout`; no caller passes its own signal). A rejected
`fetch` (no connection, or the timeout before the response) becomes
`ApiError(0, 'network_error')`. An error status becomes an `ApiError` with
the server's `code`, `message` and `field`; if its body cannot be read or
parsed, or lacks that shape, `toApiError()` swallows the failure and returns
`ApiError(status, 'unexpected_response')`. Only a failure while reading a
successful response's body passes through as the original error (shown as a
generic message). If the timeout has fired, both cases become
`network_error`. `getSession()` shares one pending request within the tab and
serialises session loads across tabs with the Web Lock
`learning-evidence-studio:session`, so two first visits cannot create two
sessions whose cookie and token disagree. Without Web Locks (outside HTTPS
or localhost) it fails with `session_lock_unavailable`.

**`useSessionLifecycle`, the shell's state.** It owns the assessment, the
example, the entered state, the conflict notice, the count of writes in
flight and Start over.

- *Load*: session, then the assessment or else the example. With nothing
  entered yet it enters the remembered state, or else the server's.
- *Refresh versus reload*: `refresh()` loads in place, views keep unsaved
  input; `reload()` clears everything, resets views (`onReload`) and loads.
- *Generations*: each refresh or reload starts one. A `transition()` from an
  older generation does nothing, and a transition during an in-place load
  makes that load's result stale, so no older response overwrites a newer.
- *Conflict take-over*: `handleConflict()` refreshes in place on `409`
  `stale_revision`, `invalid_state` or `assessment_exists`, and reloads fully
  on `403 csrf_failed` (session reset in another tab). Nothing is resent.
- *Start over*: confirms, deletes the session, forgets the entered step and
  reloads. It is disabled during a write or load and after a failed in-place
  load, when the client may hold the token of a session not shown.

**`useAction` and `ActionHostContext`.** User actions (saving the setup and
drafting, approving, saving an answer, finishing, saving a decision) run
through `useAction().run()`, which tracks `pending` and `error`.
State-changing actions register with the shell through `beginWrite()`;
failures are offered to `handleConflict()` first and shown by the view only
if the shell does not take them. Loads do not go through it: the shell's
session, assessment and example loads live in `useSessionLifecycle`, and
`ReportView` loads the report in its own effect with its own error state and
retry. `ReportView` reads `writing` from the context to disable Print while
a decision is saving.

**Feature views.** `features/setup` (`SetupView`, `QuestionReview`,
`QuestionCard`), `features/interview` (`HandoffView`, `InterviewView`,
`QuestionStep`, `FinishConfirm`) and `features/report` (`ReportView`,
`GoalCard`, `DecisionForm`, `DecisionChip`). `App.tsx` chooses the view from
the state, the handoff and whether question drafts exist for the current
revision; views call `api.ts` and report results back through callbacks.
`App` keeps question drafts for one assessment id and revision; a newer
revision or another assessment makes them inapplicable.

**Derived handoff and remembered step.** `handoff` is
`state !== 'setup' && state !== entered`. `enteredStorage.ts` keeps
`{id, state}` under `learning-evidence-studio:entered` in local storage, so
reloading a handoff screen, or opening a new tab, normally shows the handoff
again. It does not hold once another tab of the same browser has moved on
(all tabs share the one record), when the storage is cleared or unavailable,
or in another browser. Storage failures are ignored, and the app then enters
what it finds.

**Three-way merge of a setup changed elsewhere.** When the shell receives a
newer revision while the setup form is open, `SetupView` merges it during
render with `mergeSetup(base, mine, theirs)` per field: a field changed only
in the store takes the stored value, a field changed differently on both sides
keeps the typed value and offers "Use the saved version" or "Keep mine", and
saving is blocked until each choice is made. To recognise its own creates
after lost responses, the form records every setup it sent with its create;
if a replayed create returns a setup it never sent, it treats this as a
conflict instead of saving over it.

**Leave warnings.** `useLeaveWarning()` asks before leaving while input is
unsaved: a changed setup form, edited question drafts, unsaved answer text,
or a decision form that differs from the saved decision.

**Focus management.** `ViewHeading` sets the document title and focuses the
view's single `h1` in a layout effect, so no new view shows without focus.
Interview steps focus their heading on navigation, `useFieldErrors()` the
control named by a `422`; adding or removing a goal or question moves focus
to a defined control.

**Print.** "Print report / PDF" calls `window.print()`, disabled while a
decision saves. Print styles hide controls, live status, role band and step
bar; the browser journey checks under print media that decisions, notes,
citations and answers show and no button, input or textarea does.

## Testing and delivery

| Layer | Tool | What it checks |
| --- | --- | --- |
| Backend | pytest | Every endpoint against a real SQLite file per test (`tmp_path`): contracts, validation messages, ownership, state rules, error bodies, headers, configuration; pure rules in isolation; races on one file with threads and pause points. |
| Frontend units | Vitest, jsdom, Testing Library, user-event | `api.ts` against a mocked `fetch`; views and the shell with `api.ts` mocked: conflicts, reloads, handoffs, merge, focus, leave warnings. |
| Browser journey | Playwright in Chromium, Firefox and WebKit, with `@axe-core/playwright` | The full flow through the real UI and API, an edited assignment with hand-written questions, print media, and axe scans that fail on serious or critical violations. |

`make check` is the single entry point: lint (ruff, ESLint, Prettier), type
checks (mypy strict, `tsc -b`), both unit suites and the production build.
`make e2e` starts its own API and Vite servers on ports 8000 and 5173 with a
fresh temporary database; with `E2E_BASE_URL` it targets a running deployment
instead.

CI (`.github/workflows/check.yml`) runs on pushes to `main` and on pull
requests, with read-only repository permissions, in two jobs: `check` runs
`make setup` and `make check`; `e2e` installs the three browsers and runs
`make e2e`. CI does not build the Docker image.

The `Dockerfile` has three stages: Node builds the UI, uv installs the locked
runtime dependencies without the dev group, and the final Python image copies
the virtual environment, the UI build and `backend/studio`. It runs
`gunicorn --workers 1 --worker-class gthread --threads 8` on port 8000, with
a health check on `/api/health`; `docker compose up --build` runs it.

## Decisions and trade-offs

| Decision | Reason | Cost |
| --- | --- | --- |
| SQLAlchemy Core, no ORM | Each statement, lock and conditional update is visible in the use case. | Rows are mapped to Pydantic models by hand (`list_questions`, `get_assessment`, `get_report`). |
| One gunicorn process with 8 threads | A deployment choice that is enough for a supervised single-device session; more workers would not add write throughput, because SQLite serialises writers across threads and processes alike. | No parallelism across CPU cores; writes wait for the lock, and one that SQLite gives up on after its busy timeout answers `503 busy`. |
| Client-generated ids and `PUT` for create | A retried create after a lost response cannot make a second assessment. | The client must keep the id for the life of the form; a replay must be told apart from a change made elsewhere (`SetupView`). |
| Revision only on writes that depend on what the client saw | Setup edits and transitions cannot apply to an outdated picture. | Answers and decisions are last-write-wins between tabs. |
| No client-side router or state library | The view follows from the server's state and the entered step, held in one hook. | The URL is always `/`; there are no deep links and the back button does not move between steps. |
| Question drafts kept in the browser | Nothing is stored that the teacher has not approved. | A reload before approval loses edits; the page warns first. |
| Ready-made questions only for the unchanged example | No question generator exists; the offline set fits only that material. | Unless title, file name, goal texts and source text (line endings aside, `matches_example()`) equal the example's, the questions are written by hand (`mode: "manual"`). |
| One assessment per session | A unique constraint keeps one owner and one flow per device. | A second assessment needs Start over, which deletes the first. |
| Anonymous session with a hashed token | No accounts to manage for a supervised, single-device session. | No authentication or roles; anyone with the browser has access. |

## Known limits

The README lists the product limits under
[Limits of this prototype](../README.md#limits-of-this-prototype). The
architectural ones:

- One SQLite file and one process. The code paths written for other
  databases have not been exercised.
- No schema migrations; `create_all()` does not change existing tables.
- Server-side data never expires; a session ends only through Start over or
  by removing the volume.
- Session loading requires Web Locks, which browsers offer only in a secure
  context (HTTPS or localhost).
- The handoff and the roles are enforced only by the UI.
