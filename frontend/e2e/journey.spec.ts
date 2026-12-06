import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'

const Q1_ANSWER =
  'The lookup finds no row, so the branch on line 3 returns <b>missing</b> with 404.'
const Q2_ANSWER =
  'Catch the store timeout and return 503 so the client retries.'
const G2_NOTE = 'Ask which failure the new test would simulate.'
const PASSWORD = crypto.randomUUID()

/** Register a new teacher; every test and browser gets its own (one database). */
async function registerTeacher(page: Page): Promise<string> {
  const email = `teacher-${crypto.randomUUID()}@example.com`
  await page.goto('/')
  await expect(heading(page, 'Sign in')).toBeFocused()
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await expect(heading(page, 'Create an account')).toBeFocused()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(heading(page, 'Your assessments')).toBeFocused()
  await expect(page).toHaveURL(/\/assessments$/)
  await expectAccessible(page)
  return email
}

async function newAssessment(page: Page) {
  await page.getByRole('link', { name: 'New assessment' }).click()
  await expect(heading(page, 'Set up an assessment')).toBeFocused()
}

/** Fail on serious or critical axe violations only. */
async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze()
  const severe = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)
  expect(severe).toEqual([])
}

function heading(page: Page, name: string) {
  return page.getByRole('heading', { level: 1, name })
}

function goalCard(page: Page, label: 'G1' | 'G2') {
  return page.getByRole('article', { name: new RegExp(`^${label} `) })
}

async function decide(
  card: Locator,
  decision: string,
  questionLabel: string,
  note?: string,
) {
  await card.getByRole('radio', { name: decision }).check()
  if (note) await card.getByRole('textbox', { name: 'Teacher note' }).fill(note)
  await card
    .getByRole('checkbox', { name: new RegExp(`^${questionLabel} `) })
    .check()
  await card.getByRole('button', { name: 'Save decision' }).click()
  await expect(card.getByRole('status')).toHaveText('Decision saved.')
}

async function expectDecisions(page: Page) {
  const g1 = goalCard(page, 'G1')
  const g1Decision = g1.getByRole('region', { name: 'Saved decision' })
  await expect(g1Decision).toContainText('Sufficient evidence')
  await expect(g1Decision).toContainText('Cited evidence: Q1')
  await expect(g1.getByText(Q1_ANSWER, { exact: true })).toBeVisible()

  const g2Decision = goalCard(page, 'G2').getByRole('region', {
    name: 'Saved decision',
  })
  await expect(g2Decision).toContainText('Follow-up needed')
  await expect(g2Decision).toContainText('Cited evidence: Q3')
  await expect(g2Decision).toContainText(G2_NOTE)
}

/** Under print media, what the teacher prints must be visible, not merely present. */
async function expectPrintedDecisions(page: Page) {
  const printed: [label: 'G1' | 'G2', decision: string, cited: string][] = [
    ['G1', 'Sufficient evidence', 'Cited evidence: Q1'],
    ['G2', 'Follow-up needed', 'Cited evidence: Q3'],
  ]
  for (const [label, decision, cited] of printed) {
    const saved = goalCard(page, label).getByRole('region', {
      name: 'Saved decision',
    })
    await expect(saved.getByText(decision, { exact: true })).toBeVisible()
    await expect(saved.getByText(cited, { exact: true })).toBeVisible()
  }
  await expect(
    goalCard(page, 'G2')
      .getByRole('region', { name: 'Saved decision' })
      .getByText(G2_NOTE),
  ).toBeVisible()
  await expect(
    goalCard(page, 'G1').getByText(Q1_ANSWER, { exact: true }),
  ).toBeVisible()

  const controls = await page.locator('button, input, textarea').all()
  expect(controls.length).toBeGreaterThan(0)
  for (const control of controls) {
    await expect(control).toBeHidden()
  }
}

test('teacher sets up, student answers, teacher decides', async ({
  page,
  browser,
  baseURL,
}) => {
  // Teacher: setup and question review.
  const email = await registerTeacher(page)
  await expect(page.getByText('No assessments yet.')).toBeVisible()
  await newAssessment(page)
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Review question drafts' }).click()

  await expect(heading(page, 'Review question drafts')).toBeVisible()
  await expect(page).toHaveURL(/\/assessments\/[0-9a-f-]{36}$/)
  const assessmentId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  await expectAccessible(page)
  await page
    .getByRole('button', { name: 'Approve and start interview' })
    .click()

  // Student: interview.
  await expect(heading(page, 'Student sign-in')).toBeVisible()
  await page
    .getByRole('button', { name: 'Start interview on this device' })
    .click()

  await expect(heading(page, 'Assessment interview')).toBeVisible()
  await expect(page.getByText('Referenced lines 3–4')).toBeVisible()
  await expectAccessible(page)
  const answer = page.getByRole('textbox', { name: 'Your answer' })
  // In one column the student reads the code before the question.
  const desktop = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  // The hint closes the source column; the form holds the prompt and answer.
  const [code, question] = await Promise.all([
    page.getByText('Read the code before answering.').boundingBox(),
    page.getByRole('form').boundingBox(),
  ])
  expect(code && question && code.y + code.height <= question.y).toBe(true)
  if (desktop) await page.setViewportSize(desktop)
  await answer.fill(Q1_ANSWER)
  await page.getByRole('button', { name: 'Save and continue' }).click()

  await expect(page.getByText('Question 2 of 3')).toBeVisible()
  await answer.fill(Q2_ANSWER)
  await page.getByRole('button', { name: 'Save and continue' }).click()

  await expect(page.getByText('Question 3 of 3')).toBeVisible()
  await page.getByRole('button', { name: 'Skip question' }).click()

  await expect(page.getByText('2 answered')).toBeVisible()
  await expect(page.getByText('1 skipped')).toBeVisible()
  await page.getByRole('button', { name: 'Finish interview' }).click()

  // Teacher: report and decisions.
  await expect(
    heading(page, 'Hand the device back to your teacher'),
  ).toBeVisible()
  // A reload while the student holds the device must not open the report.
  await page.reload()
  await expect(
    heading(page, 'Hand the device back to your teacher'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Open teacher review' }).click()

  await expect(heading(page, 'Evidence report')).toBeVisible()
  await expectAccessible(page)
  await decide(goalCard(page, 'G1'), 'Sufficient evidence', 'Q1')
  await decide(goalCard(page, 'G2'), 'Follow-up needed', 'Q3', G2_NOTE)
  await expectDecisions(page)

  await page.reload()
  await expect(heading(page, 'Evidence report')).toBeVisible()
  await expectDecisions(page)

  await page.emulateMedia({ media: 'print' })
  await expectPrintedDecisions(page)
  await page.emulateMedia({ media: 'screen' })

  // From the saved decision to the evidence it cites, then to its lines.
  const g1 = goalCard(page, 'G1')
  await g1
    .getByRole('region', { name: 'Saved decision' })
    .getByRole('link', { name: 'Q1', exact: true })
    .click()
  const q1Evidence = page.locator(':target')
  await expect(q1Evidence).toContainText(Q1_ANSWER)
  await expect(q1Evidence).toBeInViewport()
  await q1Evidence
    .getByRole('link', { name: 'Show lines 3–4 in the source' })
    .click()
  const source = page.locator(':target')
  await expect(source).toContainText('Referenced lines 3–4')
  await expect(source).toBeInViewport()

  // On paper the number of a referenced line is as dark as its code (on
  // screen it is lightened for the dark panel).
  await page.emulateMedia({ media: 'print' })
  const referenced = source.locator('.is-referenced').first()
  // The cast stands in for the DOM library, which this file is checked without.
  const printedColor = (selector: string) =>
    referenced.locator(selector).evaluate(
      (element) =>
        (
          globalThis as unknown as {
            getComputedStyle(of: unknown): { color: string }
          }
        ).getComputedStyle(element).color,
    )
  expect(await printedColor('.source-panel__number')).toBe(
    await printedColor('code'),
  )
  await page.emulateMedia({ media: 'screen' })

  // Another teacher (a fresh context) cannot see this report.
  const other = await browser.newContext()
  const anonymous = (await (
    await other.request.get(`${baseURL}/api/session`)
  ).json()) as { csrfToken: string }
  const registered = await other.request.post(`${baseURL}/api/auth/register`, {
    data: {
      email: `other-${crypto.randomUUID()}@example.com`,
      password: PASSWORD,
    },
    headers: { 'X-CSRF-Token': anonymous.csrfToken },
  })
  expect(registered.status()).toBe(201)
  const response = await other.request.get(
    `${baseURL}/api/assessments/${assessmentId}/report`,
  )
  expect(response.status()).toBe(404)
  await other.close()

  // The dashboard lists it; signing out and in again keeps it.
  await page.getByRole('link', { name: 'Your assessments' }).click()
  await expect(heading(page, 'Your assessments')).toBeFocused()
  await expect(page.getByRole('listitem')).toContainText('In review')
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page, 'Sign in')).toBeFocused()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(heading(page, 'Your assessments')).toBeFocused()

  // Deleting asks first and names what goes with it.
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toBe(
      'Delete “Reservation lookup”? This also deletes its learning goals, 3 questions, 2 answers, and 2 decisions. You cannot undo this.',
    )
    void dialog.accept()
  })
  await page.getByRole('button', { name: 'Delete Reservation lookup' }).click()
  await expect(page.getByText('No assessments yet.')).toBeVisible()
})

test('teacher settings and student sign-in use separate sessions', async ({
  page,
  browser,
}) => {
  await registerTeacher(page)
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(heading(page, 'Settings')).toBeVisible()
  await page.getByLabel('Provider', { exact: true }).selectOption('anthropic')
  await page.getByLabel('Model (optional)').fill('claude-test')
  await page.getByLabel('API key').fill(crypto.randomUUID())
  await page.getByRole('button', { name: 'Save AI settings' }).click()
  await expect(page.getByText('AI settings saved.')).toBeVisible()
  await expect(page.getByLabel('API key')).toHaveValue('')
  const connections = page.getByRole('list', {
    name: 'Configured AI connections',
  })
  await expect(connections).toContainText('Anthropic (Claude)')
  await expect(connections).toContainText('claude-test')
  await expectAccessible(page)
  await page.getByRole('link', { name: 'New assessment' }).click()
  await expect(
    page.getByRole('button', { name: 'Generate with AI' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Review question drafts' }).click()
  await expect(
    page.getByRole('button', { name: 'Generate with AI' }),
  ).toBeEnabled()
  await page
    .getByRole('button', { name: 'Approve and start interview' })
    .click()
  await page
    .getByRole('button', { name: 'Create student sign-in code' })
    .click()
  const code = await page
    .getByRole('status')
    .filter({ hasText: 'Sign-in code' })
    .locator('code')
    .innerText()

  const learnerContext = await browser.newContext()
  const learner = await learnerContext.newPage()
  try {
    await learner.goto(new URL('/login', page.url()).href)
    await learner.getByRole('button', { name: 'Student', exact: true }).click()
    await learner.getByLabel('Sign-in code').fill(code)
    await learner.getByRole('button', { name: 'Sign in as student' }).click()
    await expect(learner).toHaveURL(/\/student$/)
    await expect(heading(learner, 'Assessment interview')).toBeVisible()
    await expectAccessible(learner)
    await learner.goto(new URL('/teacher/settings', page.url()).href)
    await expect(learner).toHaveURL(/\/student$/)
    await expect(heading(learner, 'Assessment interview')).toBeVisible()
    for (let question = 1; question <= 3; question += 1) {
      await expect(learner.getByText(`Question ${question} of 3`)).toBeVisible()
      await learner.getByRole('button', { name: 'Skip question' }).click()
    }
    await learner.getByRole('button', { name: 'Finish interview' }).click()
    await expect(heading(learner, 'Interview submitted')).toBeVisible()
    await page.getByRole('button', { name: 'Refresh assessment' }).click()
    await expect(heading(page, 'Evidence report')).toBeVisible()
  } finally {
    await learnerContext.close()
  }
})

test('teacher keeps the ready-made questions and writes one for an edited goal', async ({
  page,
}) => {
  const g1 =
    'G1 · Explain how a missing reservation is handled and justify the response.'
  const newGoal = 'Handle a store timeout and justify the status code.'
  const written = [
    [g1, 'Knowledge', 'Why does a missing reservation return 404?', '3', '4'],
    [
      `G2 · ${newGoal}`,
      'Application',
      'What would you return on a timeout?',
      '2',
      '2',
    ],
    [
      `G2 · ${newGoal}`,
      'Self-evaluation',
      'Which test shows your change works?',
      '2',
      '5',
    ],
  ]

  await registerTeacher(page)
  await newAssessment(page)
  await page.getByRole('textbox', { name: 'G2' }).fill(newGoal)
  await page.getByRole('button', { name: 'Review question drafts' }).click()

  // G1 is still the example's goal, so it keeps its ready-made question.
  await expect(heading(page, 'Review question drafts')).toBeVisible()
  await expect(page.getByText('Offline question set')).toBeVisible()
  const ready = page.getByRole('group', { name: 'Q1' })
  await expect(ready.getByRole('textbox', { name: 'Question' })).toHaveValue(
    written[0][2],
  )
  await expect(
    page.getByText('Add 2 more questions. G2 has no question yet.'),
  ).toBeVisible()
  const approve = page.getByRole('button', {
    name: 'Approve and start interview',
  })
  await expect(approve).toBeDisabled()

  for (const [
    index,
    [goal, factor, prompt, first, last],
  ] of written.entries()) {
    if (index === 0) continue
    await page.getByRole('button', { name: 'Add question' }).click()
    const card = page.getByRole('group', { name: `Q${index + 1}` })
    const question = card.getByRole('textbox', { name: 'Question' })
    await expect(question).toBeFocused()
    await card
      .getByRole('combobox', { name: 'Learning goal' })
      .selectOption({ label: goal })
    await card
      .getByRole('combobox', { name: 'Factor' })
      .selectOption({ label: factor })
    await question.fill(prompt)
    await card.getByRole('spinbutton', { name: 'First line' }).fill(first)
    await card.getByRole('spinbutton', { name: 'Last line' }).fill(last)
  }
  await expect(page.getByText('Ready to approve.')).toBeVisible()
  await expectAccessible(page)
  await approve.click()

  await expect(heading(page, 'Student sign-in')).toBeVisible()
  await page
    .getByRole('button', { name: 'Start interview on this device' })
    .click()

  await expect(heading(page, 'Assessment interview')).toBeVisible()
  await expect(page.getByText('Question 1 of 3')).toBeVisible()
  await expect(page.getByText(written[0][2])).toBeVisible()
  await expect(page.getByText('Referenced lines 3–4')).toBeVisible()
})
