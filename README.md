# Learning Evidence Studio

A small web app for one supervised assessment conversation. A teacher picks a
piece of student work and the learning goals it should demonstrate, the student
answers a few questions about that work on the same device, and the teacher
then decides, goal by goal, whether the answers are sufficient evidence, citing
the answers the decision rests on.

It is a prototype built around one question: after a submission is handed in,
what should a teacher ask to see the skill itself, and which observation does
the judgement rest on? See [Research basis](#research-basis).

**Status.** The whole flow works offline with a built-in example. Questions
come from a ready-made set for that example, or the teacher writes them. Live
question generation by a language model is not implemented.

## How it works

The app runs on one device that changes hands twice.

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

Open <http://127.0.0.1:8000>, not the `0.0.0.0` address in the server log:
browsers do not treat that one as a secure context, and the app needs one.
The built-in example ("Reservation lookup", a
five-line Flask-style function with two learning goals) is loaded.

1. Press **Review question drafts**, then **Approve and start interview**.
2. On the handoff screen press **Start interview**. Answer or skip the three
   questions and press **Finish interview**.
3. Press **Open teacher review**. For each goal choose a decision, tick the
   answers it rests on and press **Save decision**. Follow a cited label such
   as "Q1" to jump to the answer, or a line reference to highlight those lines
   in the source.
4. **Print report / PDF** prints the same evidence and decisions.

**Start over** in the header deletes the assessment with its answers and
decisions and brings back the example.

The ready-made questions belong to the example. If you add or change a goal,
the goals you left alone keep theirs and you write one for each new goal; if
you change the title, file name or source, you write them all.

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

- There are no accounts. The browser gets an anonymous session cookie; the
  server stores only a hash of it.
- A session holds one assessment: its title, source text, goals, questions,
  the student's answers and the teacher's decisions. Another browser cannot
  read it.
- **Start over** deletes all of it for that session. Nothing on the server
  expires on its own, while access depends on the browser's session cookie:
  once the browser drops it, the data stays stored but can no longer be opened.
  `docker compose down -v` removes the volume with every session.
- The browser also keeps one small record in its local storage: the id of the
  assessment and the step last opened on this device, so that a reload does
  not skip a handoff screen. **Start over** removes it.
- The app makes no requests to other services and has no analytics.

## Limits of this prototype

- Built for a demonstration with synthetic material. It has no teacher or
  student accounts, no roles enforced by login and no data retention policy,
  so it is not ready for real student data.
- One device, one assessment per session. Question drafts being edited live in
  the browser until they are approved; a reload before that loses them (the
  page asks first).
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
