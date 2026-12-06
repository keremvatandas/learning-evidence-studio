import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { DATABASE_PATH, removeDatabase } from './e2e/database.ts'

// E2E_BASE_URL targets a running deployment; the run then starts no servers
// and leaves its database alone.
const deployment = process.env.E2E_BASE_URL

// Otherwise every run starts from an empty database; the teardown deletes it again.
if (!deployment) removeDatabase()

export default defineConfig({
  testDir: './e2e',
  outputDir: join(tmpdir(), 'studio-e2e-results'),
  globalTeardown: deployment ? undefined : './e2e/teardown.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: deployment ?? 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: deployment
    ? undefined
    : [
        {
          command: 'uv run flask --app studio.app:create_app run --port 8000',
          cwd: '../backend',
          env: {
            STUDIO_DATABASE_URL: `sqlite:///${DATABASE_PATH}`,
            STUDIO_TEACHER_REGISTRATION_OPEN: 'true',
          },
          url: 'http://127.0.0.1:8000/api/health',
          reuseExistingServer: false,
        },
        {
          command: 'npm run dev',
          url: 'http://127.0.0.1:5173',
          reuseExistingServer: false,
        },
      ],
})
