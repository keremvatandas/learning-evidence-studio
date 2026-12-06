# Learning Evidence Studio

A Flask and React prototype for assessing what a student understands about
submitted code. Teachers prepare questions tied to learning goals and source
lines. Students answer in a short interview, and teachers cite those answers
when recording a decision for each goal.

## Run the demo with Docker

You need Docker with Compose 2.24 or newer and port 8000 free. Run these
commands from the repository root. The demo uses a dedicated Compose volume
and a built-in sample, so you can run it without an AI account or API key.

```bash
docker compose -p learning-evidence-studio-demo run --rm --build studio \
  flask --app studio.app:create_app seed-demo &&
docker compose -p learning-evidence-studio-demo up -d
```

Open <http://127.0.0.1:8000>. On the first run, `seed-demo` prints the
**Teacher email**, **Teacher password**, and **Student sign-in code** in your
terminal. Use a private window or a separate browser for the student so the
two roles have separate sessions.

1. Select **Teacher** and sign in as `demo-teacher@example.com` with the
   generated password. Open **Reservation lookup** from **Your assessments**.
2. In the separate window, select **Student** and enter the printed code.
   It is valid for one use within an hour. Answer or skip the questions and
   select **Finish interview**. For a supervised demo on one device, select
   **Start interview on this device** in the teacher's window instead. This
   ends separate student access and keeps any saved answers.
3. In the teacher's window, select **Refresh assessment** after a separate
   session, or **Open teacher review** after a supervised handoff. In **Evidence
   report**, select a decision, cite an answer, and save it. A **Follow-up
   needed** decision also requires a note.

`seed-demo` keeps the existing account on later runs. If you lose the demo
password, start the container and set a new one with this command:

```bash
docker compose -p learning-evidence-studio-demo exec studio \
  flask --app studio.app:create_app reset-password demo-teacher@example.com
```

To replace an expired or used code before any answer or skip is saved, select
**Create student sign-in code** on the assessment. If the interview already
has answers or has finished, select **New interview for another student** and
create a code for the copy.

Stop the demo with the following command. The Compose volume retains its data.

```bash
docker compose -p learning-evidence-studio-demo down
```

## Run locally without Docker

Install [uv](https://docs.astral.sh/uv/), Node.js 26 and `make`. The backend
uses Python 3.14, which `uv` can install. Free ports 8000 and 5173 before running
the following commands.

```bash
make setup-demo
make dev
```

Open <http://127.0.0.1:5173> and use the credentials printed by
`make setup-demo`. To reset the local demo password, run
`uv run flask --app studio.app:create_app reset-password demo-teacher@example.com`
from `backend/` with the same database configuration.

## Generate questions with AI

In the teacher dashboard, open **Settings**. Select **OpenAI**, **Anthropic**,
or **MiniMax**, enter your provider API key, then select **Save AI settings**
and **Test connection**. Open **New assessment**, choose **Generate with AI**,
and review the suggested questions before approving the interview.

Generation sends the submitted source and learning goals to the configured
provider. Use synthetic material for the demo. To configure server defaults
or a compatible endpoint, see [.env.example](.env.example). If you use personal
keys, back up the key that encrypts them: the database file name plus `.ai-key`
(with the default and Compose database, `studio.db.ai-key` beside `studio.db`),
or `.studio-ai-key` in the instance folder for other databases. Setting
`STUDIO_AI_SETTINGS_ENCRYPTION_KEY` replaces the file.

## Demo screenshots

| Screen | What to look for |
| --- | --- |
| [AI question review](docs/screenshots/01-ai-question-review.jpg) | Editable drafts show the learning goal, evidence factor and referenced source lines. |
| [Student interview](docs/screenshots/02-student-interview.jpg) | The student explains why a missing reservation returns `404`, with the relevant lines highlighted. |
| [Evidence report](docs/screenshots/03-evidence-report.jpg) | The teacher cites answers to record sufficient evidence and request a follow-up test. |

![Student interview with an example answer and highlighted Python source lines](docs/screenshots/02-student-interview.jpg)

## Development and reference

- Run `make setup` for locked dependencies and `make check` for lint, type
  checks, unit and integration tests, and the frontend build.
- To run browser tests, install the Playwright browsers with
  `npm --prefix frontend exec -- playwright install chromium firefox webkit`,
  free ports 8000 and 5173, and run `make e2e`.
- Implementation and API details are in [architecture](docs/architecture.md),
  the [HTTP API guide](docs/api.md), and a [worked API example](docs/api-example.md).
  Swagger UI is available at <http://127.0.0.1:8000/api/docs> when the backend runs.
- The evidence factors are based on the Pedagogical Multi-Factor Assessment
  model by [Hämäläinen and Leiviskä (2025)](https://aclanthology.org/2025.iwclul-1.1/).

[MIT License](LICENSE)
