import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'

const Q1_ANSWER =
  'The lookup finds no row, so the branch on line 3 returns <b>missing</b> with 404.'
const Q2_ANSWER =
  'Catch the store timeout and return 503 so the client retries.'
const G2_NOTE = 'Ask which failure the new test would simulate.'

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
  await page.goto('/')
  await expect(heading(page, 'Set up an assessment')).toBeFocused()
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Review question drafts' }).click()

  await expect(heading(page, 'Review question drafts')).toBeVisible()
  await expectAccessible(page)
  await page
    .getByRole('button', { name: 'Approve and start interview' })
    .click()

  // Student: interview.
  await expect(heading(page, 'Hand the device to the student')).toBeVisible()
  await page.getByRole('button', { name: 'Start interview' }).click()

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

  // Another device (a fresh context) cannot see this report.
  const session = await page.request.get('/api/session')
  const { assessment } = (await session.json()) as {
    assessment: { id: string }
  }
  const other = await browser.newContext()
  const response = await other.request.get(
    `${baseURL}/api/assessments/${assessment.id}/report`,
  )
  expect(response.status()).toBe(404)
  await other.close()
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

  await page.goto('/')
  await expect(heading(page, 'Set up an assessment')).toBeFocused()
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

  await expect(heading(page, 'Hand the device to the student')).toBeVisible()
  await page.getByRole('button', { name: 'Start interview' }).click()

  await expect(heading(page, 'Assessment interview')).toBeVisible()
  await expect(page.getByText('Question 1 of 3')).toBeVisible()
  await expect(page.getByText(written[0][2])).toBeVisible()
  await expect(page.getByText('Referenced lines 3–4')).toBeVisible()
})
