import { expect, test, type Page } from '@playwright/test'

/** Every GET /api/session the page sends, with whether it set a cookie. */
function trackSessionLoads(page: Page, created: Promise<boolean>[]) {
  page.on('response', (response) => {
    const request = response.request()
    if (request.method() === 'GET' && response.url().endsWith('/api/session')) {
      created.push(
        response.headerValue('set-cookie').then((cookie) => cookie !== null),
      )
    }
  })
}

test('Swagger UI and the app start one session, not two, when both ask at once', async ({
  context,
}) => {
  const created: Promise<boolean>[] = []
  const docs = await context.newPage()
  trackSessionLoads(docs, created)
  await docs.goto('/api/docs')
  const getSession = docs.locator('#operations-Session-getSession')
  await getSession.locator('.opblock-summary').click()
  await getSession.getByRole('button', { name: 'Try it out' }).click()

  // Hold the first session load, so that a second one sent without the
  // shared lock would reach the server before the first has set the cookie.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let loads = 0
  await context.route('**/api/session', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    loads += 1
    if (loads === 1) await held
    return route.continue()
  })

  const app = await context.newPage()
  trackSessionLoads(app, created)
  void app.goto('/')
  await expect.poll(() => loads).toBe(1)

  // Under the shared lock "Try it out" waits for the app's load to finish, so
  // no second request may arrive while the first is held. The bound only
  // limits how long the test waits for a request that must not come.
  const overlapping = docs
    .waitForRequest('**/api/session', { timeout: 1000 })
    .then(
      () => true,
      () => false,
    )
  await getSession.getByRole('button', { name: 'Execute' }).click()
  const overlapped = await overlapping
  release()

  expect(overlapped).toBe(false)
  await expect(
    getSession.locator('.live-responses-table tbody .response-col_status'),
  ).toHaveText('200')
  await expect(
    app.getByRole('heading', { level: 1, name: 'Sign in' }),
  ).toBeVisible()
  // The app loads the session twice (dashboard, then sign-in); one is created.
  expect((await Promise.all(created)).filter(Boolean)).toHaveLength(1)
})
