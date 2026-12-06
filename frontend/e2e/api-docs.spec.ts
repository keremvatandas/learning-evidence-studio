import { expect, test } from '@playwright/test'

// Strings, because the e2e TypeScript project has no DOM types. The page records every
// CSP violation from navigation on, so one that the console does not show is kept too.
const RECORD_VIOLATIONS = `window.cspViolations = []
document.addEventListener('securitypolicyviolation', (event) =>
  window.cspViolations.push(event.effectiveDirective + ' blocked ' + event.blockedURI))`
const PAINTED = `document.fonts.ready.then(() => new Promise((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`

test('the API reference renders under its Content-Security-Policy', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  await page.addInitScript({ content: RECORD_VIOLATIONS })

  await page.goto('/api/docs')

  // Rendered: a section per tag and a block per operation the document lists.
  const spec = (await (await page.request.get('/api/openapi.json')).json()) as {
    tags: unknown[]
    paths: Record<string, Record<string, unknown>>
  }
  const operations = Object.values(spec.paths).flatMap((item) =>
    Object.keys(item).filter((key) => key !== 'parameters'),
  )
  await expect(page.locator('.opblock-tag-section')).toHaveCount(
    spec.tags.length,
  )
  await expect(page.locator('.opblock')).toHaveCount(operations.length)
  await expect(
    page.getByText('Approve the question set and start the interview.'),
  ).toBeVisible()
  await expect(page.locator('.errors-wrapper')).toHaveCount(0)
  await expect(page.getByText('Unable to render this definition')).toHaveCount(
    0,
  )
  // Settled: no request in flight, fonts loaded, and two frames painted since.
  await page.waitForLoadState('networkidle')
  await page.evaluate(PAINTED)

  expect(await page.evaluate('window.cspViolations')).toEqual([])
  expect(problems).toEqual([])
})
