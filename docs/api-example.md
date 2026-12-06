# A worked example with `curl`

To try the API interactively instead, open Swagger UI at `/api/docs` (see
[api.md](api.md#the-reference)).

One assessment through the [HTTP API](api.md), from a new session to a saved
decision. It needs `curl`, `jq` and `uuidgen`; with `make dev` set
`API=http://127.0.0.1:8000/api`. The transcript was recorded against a local
API on port 8020 with a fresh database, and every command was run as shown.
Responses are trimmed with `…` to what the next step needs.

```bash
API=http://127.0.0.1:8020/api
WORK=$(mktemp -d)
JAR=$WORK/cookies.txt
```

**1. Open a session**, keeping the cookie and the CSRF token.

```bash
curl -si -c "$JAR" "$API/session"
CSRF=$(curl -s -b "$JAR" "$API/session" | jq -r .csrfToken)
```

```text
HTTP/1.1 200 OK
Set-Cookie: studio_session=Xmzo…; HttpOnly; Path=/; SameSite=Strict
…
{"csrfToken":"bZXD…","assessment":null}
```

**2. Create the assessment** from the example, under an id of your choice.

```bash
curl -s "$API/example" > "$WORK/example.json"
ID=$(uuidgen | tr 'A-Z' 'a-z')
curl -s -b "$JAR" -X PUT -o "$WORK/created.json" -w '%{http_code}\n' \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  --data @"$WORK/example.json" "$API/assessments/$ID"
cat "$WORK/created.json"; echo
```

```text
201
{"id":"9bd71a2b-…","title":"Reservation lookup",…,"state":"setup","revision":1,…,"goals":[{"id":"443b31aa-…","position":1,…},{"id":"87a3e9e5-…","position":2,…}],"questions":[],"answers":[]}
```

The same write without the CSRF header is refused:

```bash
curl -s -b "$JAR" -X PUT -w '\n%{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data @"$WORK/example.json" "$API/assessments/$ID"
```

```text
{"code":"csrf_failed","message":"Missing or invalid CSRF token."}

403
```

**3. Draft questions** for revision 1. The example gets the ready-made set.

```bash
curl -s -b "$JAR" -X POST -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"revision": 1, "mode": "offline"}' \
  "$API/assessments/$ID/drafts" | tee "$WORK/drafts.json"
```

```text
{"mode":"offline","questions":[{"goalId":"443b31aa-…","factor":"knowledge",…},{"goalId":"87a3e9e5-…","factor":"application",…},{"goalId":"87a3e9e5-…","factor":"self_evaluation",…}]}
```

**4. Approve** the drafts unchanged; the interview starts at revision 2.

```bash
jq '{revision: 1, questions: .questions}' "$WORK/drafts.json" |
  curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
    -H 'Content-Type: application/json' --data @- \
    "$API/assessments/$ID/interview" | tee "$WORK/interview.json"
```

```text
{"state":"interview","revision":2,"questions":[{"id":"b91a1a20-…","position":1,"goalId":"443b31aa-…",…},{"id":"662af97d-…","position":2,…},{"id":"ff44f97c-…","position":3,…}]}
```

**5. Answer** Q1 and skip Q2.

```bash
Q1=$(jq -r '.questions[0].id' "$WORK/interview.json")
Q2=$(jq -r '.questions[1].id' "$WORK/interview.json")
curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"status": "answered", "text": "No row was found, so 404 tells the client the key is unknown."}' \
  "$API/assessments/$ID/answers/$Q1"
curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"status": "skipped", "text": ""}' \
  "$API/assessments/$ID/answers/$Q2"
```

```text
{"questionId":"b91a1a20-…","status":"answered",…}
{"questionId":"662af97d-…","status":"skipped","text":"",…}
```

**6. Complete** the interview, recording the unanswered Q3 as skipped.

```bash
curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"revision": 2, "confirmSkipped": true}' \
  "$API/assessments/$ID/completion"
```

```text
{"state":"review","revision":3}
```

**7. Read the report** and take the first goal's id.

```bash
curl -s -b "$JAR" "$API/assessments/$ID/report" | tee "$WORK/report.json" |
  jq '.goals[0] | {id, text, coverage, review}'
```

```json
{
  "id": "443b31aa-…",
  "text": "Explain how a missing reservation is handled and justify the response.",
  "coverage": [{"questionId": "b91a1a20-…", "factor": "knowledge", "status": "answered"}],
  "review": {"decision": "pending", "note": "", "citedQuestionIds": [], "decidedAt": null}
}
```

**8. Record a decision** for the first goal. Citing Q2, which belongs to the
second goal, is refused; citing the answered Q1 is saved.

```bash
G1=$(jq -r '.goals[0].id' "$WORK/report.json")
curl -s -b "$JAR" -X PUT -w '\n%{http_code}\n' -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data "{\"decision\": \"sufficient\", \"note\": \"\", \"citedQuestionIds\": [\"$Q2\"]}" \
  "$API/assessments/$ID/reviews/$G1"
curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data "{\"decision\": \"sufficient\", \"note\": \"\", \"citedQuestionIds\": [\"$Q1\"]}" \
  "$API/assessments/$ID/reviews/$G1"
```

```text
{"code":"validation_error","field":"citedQuestionIds","message":"Cite only questions of this goal."}

422
{"decision":"sufficient","note":"","citedQuestionIds":["b91a1a20-…"],"decidedAt":"2026-12-05T21:05:37.854945Z","goalId":"443b31aa-…"}
```
