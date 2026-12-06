# Learning Evidence Studio

A small web app for supervised assessment conversations. A teacher signs in,
keeps assessments on one dashboard and picks student work and learning goals.
The student answers questions on the same device. The teacher decides, goal
by goal, whether the answers provide sufficient evidence and cites the
answers behind each decision.

It is a prototype built around one question: after a submission is handed in,
what should a teacher ask to see the skill itself, and which observation does
the judgement rest on? See [Research basis](#research-basis).

**Status.** The whole flow works offline with a built-in example. Teachers can
write questions for their own assignments or generate editable question drafts
with a configured AI provider.

## How it works

The sign-in page offers **Teacher** and **Student**. A teacher signs in with
an email address and password and opens **Your assessments**. A student
enters a one-time sign-in code and opens a separate interview page.

| Step | Who | What happens |
| --- | --- | --- |
| 01 Teacher prepares | Teacher | Edit the title, the source text (shown with line numbers) and one to three learning goals. Review three to five questions: each belongs to a goal, names the kind of evidence it asks for and points at source lines. Approving the set starts the interview. |
| 02 Student answers | Student | One question at a time, next to the source. Answer or skip, go back, then finish. After finishing, answers can no longer be changed. |
| 03 Teacher decides | Teacher | One card per goal with the original answers. Record "Sufficient evidence" or "Follow-up needed", cite the answers the decision rests on, add a note, print the report. |

After approval, the teacher can create a **Student sign-in code**. The code
expires after one hour and can be used once. Until the first answer or skip
is saved, creating another code revokes the previous student session. After
that, the student can continue in the same signed-in browser or with a
supervised handoff on the teacher's device. Use **New interview for another
student** to copy the assignment and questions into a separate assessment
with empty answers. Copies of older question sets that lack a required
P-MFA factor open in Setup for review.

A decision has to be backed by what the student actually wrote:

| Decision | Must cite | Note |
| --- | --- | --- |
| Sufficient evidence | at least one answered question of the same goal | optional |
| Follow-up needed | at least one question of the same goal, answered or skipped | required |

This interview applies P-MFA to a short coding assessment. The source code
is evidence of what the student produced. The questions collect complementary
evidence tied to the learning goals. The teacher interprets the answers and
cites them in the report.

A proposed code change is labelled "Proposed change · not executed": the app
never claims that code ran or that a test passed. There is no overall score, no
authorship guess and no automatic grading.

## Demo screenshots

These screenshots follow one supervised interview using the synthetic
**Reservation lookup** assignment.

| Screen | What to look for |
| --- | --- |
| [AI question review](docs/screenshots/01-ai-question-review.jpg) | The teacher reviews three editable drafts, their learning goals and evidence factors, and the source lines they reference. |
| [Student interview](docs/screenshots/02-student-interview.jpg) | The student explains why a missing reservation returns `404`, with the relevant lines highlighted next to the question. |
| [Evidence report](docs/screenshots/03-evidence-report.jpg) | The teacher cites Q1 as sufficient evidence and uses Q3 to request a follow-up test for the missing-reservation case. |

![Student interview with an example answer and highlighted Python source lines](docs/screenshots/02-student-interview.jpg)

## Run it

You need Docker with Compose 2.24 or newer. Port 8000 must be free.
For a ready-to-use sample interview and demo credentials, follow
[First run with Docker demo sign-ins](#first-run-with-docker-demo-sign-ins).

```bash
docker compose run --rm --build studio \
  flask --app studio.app:create_app create-teacher teacher@example.com
docker compose up -d
```

Open <http://127.0.0.1:8000>. The app needs a secure browser context for
Web Locks, which browsers provide on `127.0.0.1` and `localhost`.

1. The first command prompts for a password of at least eight characters.
   Under **Teacher**, sign in with that email and password.
2. On **Your assessments**, select **New assessment** to load the built-in
   example, "Reservation lookup".
3. Press **Review question drafts**, then **Approve and start interview**.
4. Create a **Student sign-in code**, then enter it under **Student** in a
   separate browser session. Answer or skip the three questions and press
   **Finish interview**. In the teacher session, press **Refresh assessment**.
5. In **Evidence report**, choose a decision for each goal, tick the
   answers it rests on and press **Save decision**. Follow a cited label such
   as "Q1" to jump to the answer, or a line reference to highlight those lines
   in the source.
6. **Print report / PDF** prints the same evidence and decisions.

While the example's title, file name and source text stay the same, each
unchanged goal keeps its ready-made questions. Write questions for the goals
you add or edit.

### First run with Docker demo sign-ins

Run both commands from the repository root. The demo uses its own Compose
project and data volume, so it can start even when the regular project's
volume contains a version 1 database. The web app needs port 8000 to be free.

```bash
docker compose -p learning-evidence-studio-demo run --rm --build studio \
  flask --app studio.app:create_app seed-demo &&
docker compose -p learning-evidence-studio-demo up -d
```

The first command prints **Teacher email**, **Teacher password** and
**Student sign-in code** in your terminal. Copy the values from that output.
If you want a `demo-login.txt` file, save the printed values locally.

1. Open <http://127.0.0.1:8000>. Under **Teacher**, sign in as
   `demo-teacher@example.com` with the generated password. Open
   **Reservation lookup** from **Your assessments**.
2. Open the same address in a private browsing window or a separate browser.
   Select **Student** and enter the printed code. The interview starts with
   three approved questions. The code works once and expires after one hour.
3. Answer or skip the questions and select **Finish interview**. In the
   teacher window, select **Refresh assessment** to open the evidence report.

For a fresh code before any answers or skips are saved, select
**Create student sign-in code** on the teacher's assessment screen. Repeating
the setup command keeps the existing account, password and assessments. Use
**New interview for another student** when the current interview has answers.

To stop the demo containers and keep the demo data, run
`docker compose -p learning-evidence-studio-demo down`.

For a local demo without Docker, run `make setup-demo` from the repository root,
then run `make dev`. Use the printed credentials at <http://127.0.0.1:5173>.

### Enable AI question drafts

On the teacher dashboard, open **Settings**. Select **OpenAI (GPT)**,
**Anthropic (Claude)** or **MiniMax**, enter the provider's API key, and
optionally enter a model identifier. Save the settings to see the configured
provider and model under **AI connections**. A key saved here is scoped to the
teacher account. For the same provider, leave the key field blank to keep the
saved key. **Remove personal key** returns the account to the server's
configuration.

Select **Test connection** to verify the saved provider, key and model with
a built-in sample assignment. This uses the provider's quota. The app reports
key, quota and model errors when the provider identifies them.

#### Server defaults

Set `STUDIO_AI_PROVIDER` and the selected provider's `STUDIO_AI_API_KEY` in
the server environment. With Docker Compose, put them in the ignored `.env`
file and run `docker compose up -d --build studio`. If you set a Compose
project name at installation, use the same `-p` option here.

| Provider setting | Default model | Default base URL |
| --- | --- | --- |
| `openai` | `gpt-5.4-mini` | `https://api.openai.com/v1` |
| `anthropic` | `claude-haiku-5-5` | `https://api.anthropic.com/v1` |
| `minimax` | `MiniMax-M3.1-Flash` | `https://api.minimax.io/v1` |

Use `STUDIO_AI_MODEL` to select another model from the provider. Clear stale
model and URL overrides when switching providers. To connect an OpenAI-compatible
provider, select `openai` and set `STUDIO_AI_BASE_URL` to its API base, such as
`https://provider.example/v1`. The server appends `/chat/completions` for OpenAI
and MiniMax, and `/messages` for Anthropic. Compatible endpoints configured
as `openai` must accept JSON response mode and `max_completion_tokens`.
Remote providers use HTTPS. Providers on the same host as the backend can use
loopback HTTP.

For a demo using [Groq's Free Plan](https://console.groq.com/docs/rate-limits),
put these server defaults in `.env` and use a Groq API key. Model and account
quotas apply. In the teacher's settings, **Remove personal key** switches
back to the server defaults if a personal key is configured.

```dotenv
STUDIO_AI_PROVIDER=openai
STUDIO_AI_BASE_URL=https://api.groq.com/openai/v1
STUDIO_AI_MODEL=openai/gpt-oss-20b
STUDIO_AI_API_KEY=your-groq-api-key
```

Open **New assessment**, check the submission and goals, then select
**Generate with AI**. You can also generate from **Review question drafts**
before approving the interview. The server sends the numbered submission text
and learning goals. It validates that the response has three to five questions,
covers every goal, cites valid lines and includes a question each for
knowledge, application and self-evaluation. AI drafting favors three short,
open-ended questions about the solution's purpose, its behavior under a new
requirement, and how to verify that it works. Source lines remain available
as evidence for each question. Drafts may also use situated
understanding and process continuity when the material supports them.
Each AI draft suggests a **Basic**, **Intermediate** or **Advanced** difficulty
relative to its learning goal. Teachers can change or clear the level before
approval. The report shows any level that was approved. If generation fails,
the current questions stay available for editing and approval.
Teacher-written question sets also need all three P-MFA factors before approval.

Return to **Your assessments** from a teacher screen to reopen or delete an
assessment, or to sign out. Deleting asks for confirmation and removes the
assessment with its goals, questions, answers and decisions.

### Upgrade from version 1

To upgrade, start version 2 with a fresh database. The app refuses to open a
version 1 database and leaves it intact. To keep the old data, retain the old
volume or database file and point `STUDIO_DATABASE_URL` at a new file. With
Docker, another option is to use a new Compose project name, for example
`docker compose -p learning-evidence-studio-v2 up --build`. Use the same
project name in later Compose commands to keep using its volume.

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
| `STUDIO_TEACHER_REGISTRATION_OPEN` | `false` | Enables public teacher sign-up for a controlled local environment. Provision accounts with `create-teacher` by default. |
| `STUDIO_AI_PROVIDER` | `openai` | Select `openai`, `anthropic` or `minimax`. |
| `STUDIO_AI_API_KEY` | unset | API key for the selected provider. Setting it enables live question generation. |
| `STUDIO_AI_BASE_URL` | selected provider's base URL | Optional API endpoint override. |
| `STUDIO_AI_MODEL` | selected provider's default model | Optional model identifier override. |
| `STUDIO_AI_SETTINGS_ENCRYPTION_KEY` | generated locally for SQLite | Optional 32-byte URL-safe base64 encryption key for teacher credentials. Keep it with the server's secrets. |

## What is stored

- The teacher account stores an email and a scrypt password hash. The server
  stores a hash of each session cookie token.
- The teacher owns their assessments, including the source text, goals,
  questions, student answers and teacher decisions. Signing in again restores
  access to them. **Delete** removes an individual assessment and its contents.
- The browser keeps the most recently opened assessment id and the step
  entered on that device in local storage to preserve the handoff on reload.
- AI drafting sends the numbered submission text and goals to the configured
  provider only when a teacher asks for drafts. The API key stays on the server.
  The application has no analytics.
- Personal API keys are encrypted with an authenticated cipher. In SQLite
  deployments, the app creates a private `.ai-key` next to the database when
  the server has no encryption key configured. Keep that key when restoring the database. Existing v2
  databases gain the new settings and student access tables at start-up.

## Limits of this prototype

- The prototype is for supervised demos with synthetic material. During
  handoff, the student uses the teacher's signed-in browser.
- Teacher and student sessions expire eight hours after sign-in. Anonymous
  sessions expire after 30 minutes. Assessment data persists until deleted.
- When public registration is explicitly enabled, it reveals whether an email
  already has an account. There is no email verification or password reset
  email. Failed sign-ins are limited per email in the server process.
- Question drafts live in the browser until approval. Reloading before then
  loses edits, and the page asks for confirmation first.
- Live drafting allows up to two concurrent calls and ten starts per minute
  per server process. Each call can incur provider charges.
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

The six factors come from the paper. In this prototype, the submitted code
represents output. The interview asks for knowledge, application and
self-evaluation. It can also ask students to reason about a real-world
constraint (situated understanding) or discuss a documented iteration
(process continuity). Difficulty labels are a separate aid for the teacher's
review.

The assignment, the questions, the interface and the software are this
project's own. It is an independent prototype with no affiliation with, or
endorsement by, the authors or their institution. Whether it helps teachers or
learning has not been evaluated.

## License

[MIT](LICENSE)
