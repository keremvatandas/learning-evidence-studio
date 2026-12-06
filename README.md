# Learning Evidence Studio

A small web app for supervised assessment conversations. A teacher signs in,
keeps assessments on one dashboard and picks student work and learning goals.
The student answers questions on the same device. The teacher decides, goal
by goal, whether the answers provide sufficient evidence and cites the
answers behind each decision.

It is a prototype built around one question: after a submission is handed in,
what should a teacher ask to see the skill itself, and which observation does
the judgement rest on? See [Research basis](#research-basis).

**Status.** The whole flow works offline with a built-in example. Questions
come from a ready-made set for that example, or the teacher writes them. Live
question generation by a language model is not implemented.

## How it works

The teacher signs in and opens an assessment from **Your assessments**. The
assessment takes place on one device that changes hands twice.

| Step | Who | What happens |
| --- | --- | --- |
| 01 Teacher prepares | Teacher | Edit the title, the source text (shown with line numbers) and one to three learning goals. Review three to five questions: each belongs to a goal, names the kind of evidence it asks for and points at source lines. Approving the set starts the interview. |
| 02 Student answers | Student | One question at a time, next to the source. Answer or skip, go back, then finish. After finishing, answers can no longer be changed. |
| 03 Teacher decides | Teacher | One card per goal with the original answers. Record "Sufficient evidence" or "Follow-up needed", cite the answers the decision rests on, add a note, print the report. |

Between the steps a handoff screen asks for the device to be passed on before
the next person's screen opens. It is a reminder, not access control: the
session is supervised. The browser remembers which step was last opened, so
reloading a handoff screen normally shows it again. It does not hold once
another tab of the same browser has moved on, when the browser's storage is
cleared or unavailable, or in another browser.

A decision has to be backed by what the student actually wrote:

| Decision | Must cite | Note |
| --- | --- | --- |
| Sufficient evidence | at least one answered question of the same goal | optional |
| Follow-up needed | at least one question of the same goal, answered or skipped | required |

A proposed code change is labelled "Proposed change · not executed": the app
never claims that code ran or that a test passed. There is no overall score, no
authorship guess and no automatic grading.

## Run it

You need Docker with Compose 2.24 or newer. Port 8000 must be free.

```bash
docker compose up --build
```

Open <http://127.0.0.1:8000>. The app needs a secure browser context for
Web Locks, which browsers provide on `127.0.0.1` and `localhost`.

1. Press **Create an account**, enter an email and a password of at least
   eight characters, then press **Create account**. You can sign in as soon
   as the account is created.
2. On **Your assessments**, select **New assessment** to load the built-in
   example, "Reservation lookup".
3. Press **Review question drafts**, then **Approve and start interview**.
4. On the handoff screen press **Start interview**. Answer or skip the three
   questions and press **Finish interview**.
5. Press **Open teacher review**. For each goal choose a decision, tick the
   answers it rests on and press **Save decision**. Follow a cited label such
   as "Q1" to jump to the answer, or a line reference to highlight those lines
   in the source.
6. **Print report / PDF** prints the same evidence and decisions.

While the example's title, file name and source text stay the same, each
unchanged goal keeps its ready-made questions. Write questions for the goals
you add or edit.

Return to **Your assessments** from a teacher screen to reopen or delete an
assessment, or to sign out. Deleting asks for confirmation and removes the
assessment with its goals, questions, answers and decisions.

### Upgrade from version 1

To upgrade, start version 2 with a fresh database. The app refuses to open a
version 1 database and leaves it intact. To keep the old data, retain the old
volume or database file and point `STUDIO_DATABASE_URL` at a new file. If you
have decided to discard all version 1 data, `docker compose down -v` deletes
the old volume. Then `docker compose up --build` starts the app with a fresh one.

### Reset a forgotten password

The operator can reset a password and sign the teacher out of every session.
The command prompts twice for the new password.

```bash
docker compose exec studio flask --app studio.app:create_app reset-password teacher@example.com
```

For a local installation, run `uv run flask --app studio.app:create_app
reset-password teacher@example.com` from `backend/` with the same database
configuration as the server.

## Develop

You need [uv](https://docs.astral.sh/uv/) (it installs the pinned Python 3.14
if you do not have it), Node 26 and `make`. Run every command from the
repository root.

```bash
make setup   # install backend and frontend dependencies from the lock files
make check   # lint, type checks, both test suites and the production build
make dev     # API on :8000 and Vite on :5173, both reloading; Ctrl-C stops both
make openapi # rewrite docs/openapi.json after changing a handler or model
```

`make dev` stays in the foreground; open <http://127.0.0.1:5173>. It needs
ports 8000 and 5173, so stop the container first if it is running.

The browser journey starts its own servers on the same two ports, so stop
`make dev` and the container before running it. It runs in Playwright's
Chromium, Firefox and WebKit, which it needs once (on Linux add `--with-deps`
after `install` for the system libraries):

```bash
(cd frontend && npx playwright install chromium firefox webkit)
```

```bash
make e2e
```

To run the same journey against a running container instead:

```bash
E2E_BASE_URL=http://127.0.0.1:8000 npm --prefix frontend run test:e2e
```

### Layout

```text
backend/studio/    Flask API: routes.py (thin) → use cases → rules.py (pure, no Flask or database)
backend/tests/     pytest against a real temporary SQLite database
frontend/src/      React + TypeScript; api.ts is the only module that calls fetch
frontend/e2e/      Playwright journey with accessibility scans
Dockerfile         one image: the built UI served by Flask under gunicorn
compose.yaml       one container, data in a named volume
```

The server is the authority on the assessment's state (`setup` → `interview` →
`review`); the active step and role in the UI follow from it, except that a
handoff screen names the person still holding the device. Writes that change
the state carry a revision, and a stale one answers `409` and changes nothing.

### Documentation

- [docs/architecture.md](docs/architecture.md): how the system is built and
  why, from one request end to end to the trade-offs.
- [docs/api.md](docs/api.md): the HTTP API's conventions (session, CSRF,
  revisions, order of checks, errors) and how to try it in Swagger UI.
- The endpoint reference, generated from the code: Swagger UI at
  <http://127.0.0.1:8000/api/docs> while the app runs, or
  [docs/openapi.json](docs/openapi.json) (OpenAPI 3.0.3).
- [docs/api-example.md](docs/api-example.md): one assessment through the API
  with `curl`, with recorded responses.

## Configuration

Every setting is optional; see [.env.example](.env.example). With Compose, copy
it to `.env` to override the defaults.

| Variable | Default | Meaning |
| --- | --- | --- |
| `STUDIO_DATABASE_URL` | a SQLite file in the Flask instance folder; `/data/studio.db` in the container | Where the data is stored. Only SQLite has been exercised. |
| `STUDIO_STATIC_DIR` | unset; `/app/ui` in the container | Directory with the built UI. Unset, only the API is served. |
| `STUDIO_SESSION_COOKIE_SECURE` | `false` | Set to `true` when the app is served over HTTPS. |

## What is stored

- The teacher account stores an email and a scrypt password hash. The server
  stores a hash of each session cookie token.
- The teacher owns their assessments, including the source text, goals,
  questions, student answers and teacher decisions. Signing in again restores
  access to them. **Delete** removes an individual assessment and its contents.
- The browser keeps the most recently opened assessment id and the step
  entered on that device in local storage to preserve the handoff on reload.
- The app makes no requests to other services and has no analytics.

## Limits of this prototype

- The prototype is for supervised demos with synthetic material. During
  handoff, the student uses the teacher's signed-in browser. Sessions and
  assessment data have no automatic expiry.
- Anyone who can reach the server can register. Registration reveals whether
  an email already has an account. There is no email verification or password
  reset email. Failed sign-ins are limited per email in the server process.
- Question drafts live in the browser until approval. Reloading before then
  loses edits, and the page asks for confirmation first.
- Input is limited in size: source text up to 32 KiB (UTF-8), an answer up to
  4000 characters, a request body up to 64 KiB where the API reads one (GET
  and DELETE bodies are not read, so not checked).
- Exercised with SQLite only. The browser journey runs in Playwright's builds
  of Chromium, Firefox and WebKit, not in real Safari or mobile browsers. Not
  exercised: PostgreSQL, a real screen reader, a real printout.

## Research basis

The assessment factors follow the Pedagogical Multi-Factor Assessment (P-MFA)
model:

> Mika Hämäläinen and Kimmo Leiviskä. 2025. From NLG Evaluation to Modern
> Student Assessment in the Era of ChatGPT: The Great Misalignment Problem and
> Pedagogical Multi-Factor Assessment (P-MFA). In *Proceedings of the 10th
> International Workshop on Computational Linguistics for Uralic Languages*,
> pages 1–5, Joensuu, Finland. Association for Computational Linguistics.
> <https://aclanthology.org/2025.iwclul-1.1/>

The six factors and the principle of not relying on a single piece of evidence
come from that paper. This prototype shows four of the six: the submitted
output itself, and questions labelled Knowledge, Application and
Self-evaluation. Process continuity and situated understanding are not
collected.

The assignment, the questions, the interface and the software are this
project's own. It is an independent prototype with no affiliation with, or
endorsement by, the authors or their institution. Whether it helps teachers or
learning has not been evaluated.

## License

[MIT](LICENSE)
