# A worked example with `curl`

This sequence goes through the [HTTP API](api.md) from a new session to a
saved decision. It needs `curl`, `jq` and `uuidgen`. Point `API` at your
instance; with `make dev` that is `http://127.0.0.1:8000/api`. The
transcript below was recorded against an API started with
`STUDIO_DATABASE_URL=sqlite:////<temporary directory>/docs.db` on port 8020,
and every command was executed as shown. Long responses, the cookie and the
token are trimmed with `…`.

```bash
API=http://127.0.0.1:8020/api
WORK=$(mktemp -d)
JAR=$WORK/cookies.txt
```

**1. Open a session** and keep the cookie and the CSRF token.

```bash
curl -si -c "$JAR" "$API/session"
CSRF=$(curl -s -b "$JAR" "$API/session" | jq -r .csrfToken)
```

```text
HTTP/1.1 200 OK
Content-Type: application/json
Set-Cookie: studio_session=Xmzo…; HttpOnly; Path=/; SameSite=Strict
Content-Security-Policy: default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer

{"csrfToken":"bZXD…","assessment":null}
```

**2. Create the assessment** from the example with an id of your choice. The
status is printed; the body is saved and then shown.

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
{"id":"9bd71a2b-…","title":"Reservation lookup","sourceFilename":"reservation.py","sourceText":"def get_reservation(key):\n…","state":"setup","revision":1,"createdAt":"2026-12-05T21:05:37.737774Z","goals":[{"id":"443b31aa-…","position":1,"text":"Explain how a missing reservation is handled and justify the response."},{"id":"87a3e9e5-…","position":2,"text":"Handle a temporary store failure: …"}],"questions":[],"answers":[]}
```

Sending the same request again is a replay, and the same write without the
CSRF header is refused:

```bash
curl -s -b "$JAR" -X PUT -o /dev/null -w '%{http_code}\n' \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  --data @"$WORK/example.json" "$API/assessments/$ID"
curl -s -b "$JAR" -X PUT -w '\n%{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data @"$WORK/example.json" "$API/assessments/$ID"
```

```text
200
{"code":"csrf_failed","message":"Missing or invalid CSRF token."}

403
```

**3. Draft questions** for revision 1.

```bash
curl -s -b "$JAR" -X POST -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"revision": 1, "mode": "offline"}' \
  "$API/assessments/$ID/drafts" | tee "$WORK/drafts.json"
```

```text
{"mode":"offline","questions":[{"goalId":"443b31aa-…","factor":"knowledge","prompt":"Why does a missing reservation return 404?","lineStart":3,"lineEnd":4},{"goalId":"87a3e9e5-…","factor":"application","prompt":"How would you handle a temporary store failure?","lineStart":2,"lineEnd":2},{"goalId":"87a3e9e5-…","factor":"self_evaluation","prompt":"Which assumption would your new test check?","lineStart":2,"lineEnd":2}]}
```

**4. Approve** the drafts unchanged. A second approval is refused because
the state has moved on.

```bash
jq '{revision: 1, questions: .questions}' "$WORK/drafts.json" |
  curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
    -H 'Content-Type: application/json' --data @- \
    "$API/assessments/$ID/interview" | tee "$WORK/interview.json"
jq '{revision: 1, questions: .questions}' "$WORK/drafts.json" |
  curl -s -b "$JAR" -X PUT -w '\n%{http_code}\n' -H "X-CSRF-Token: $CSRF" \
    -H 'Content-Type: application/json' --data @- \
    "$API/assessments/$ID/interview"
```

```text
{"state":"interview","revision":2,"questions":[{"id":"b91a1a20-…","position":1,"goalId":"443b31aa-…","factor":"knowledge",…},{"id":"662af97d-…","position":2,…},{"id":"ff44f97c-…","position":3,…}]}
{"code":"invalid_state","message":"Cannot approve while the assessment is in interview."}

409
```

**5. Answer** Q1 and skip Q2; Q3 stays unanswered.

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
{"questionId":"b91a1a20-…","status":"answered","text":"No row was found, so 404 tells the client the key is unknown.","answeredAt":"2026-12-05T21:05:37.802663Z"}
{"questionId":"662af97d-…","status":"skipped","text":"","answeredAt":"2026-12-05T21:05:37.810615Z"}
```

**6. Complete** the interview. Without confirmation the unanswered Q3 blocks
it; with confirmation Q3 is recorded as skipped.

```bash
curl -s -b "$JAR" -X PUT -w '\n%{http_code}\n' -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"revision": 2, "confirmSkipped": false}' \
  "$API/assessments/$ID/completion"
curl -s -b "$JAR" -X PUT -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  --data '{"revision": 2, "confirmSkipped": true}' \
  "$API/assessments/$ID/completion"
```

```text
{"code":"unanswered_questions","message":"1 question(s) have no answer yet."}

409
{"state":"review","revision":3}
```

**7. Read the report**, shown here for the first goal.

```bash
curl -s -b "$JAR" "$API/assessments/$ID/report" | tee "$WORK/report.json" |
  jq '.goals[0] | {id, text, coverage, review}'
```

```json
{
  "id": "443b31aa-…",
  "text": "Explain how a missing reservation is handled and justify the response.",
  "coverage": [
    {"questionId": "b91a1a20-…", "factor": "knowledge", "status": "answered"}
  ],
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

**9. Check the session** and, optionally, **start over**.

```bash
curl -s -b "$JAR" "$API/session"
curl -s -b "$JAR" -X DELETE -o /dev/null -w '%{http_code}\n' \
  -H "X-CSRF-Token: $CSRF" "$API/session"
curl -s -b "$JAR" -o /dev/null -w '%{http_code}\n' "$API/assessments/$ID"
```

```text
{"csrfToken":"bZXD…","assessment":{"id":"9bd71a2b-…","state":"review","revision":3}}
204
404
```
