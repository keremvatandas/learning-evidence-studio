import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { DATABASE_PATH, removeDatabase } from './e2e/database.ts'

// Every run starts from an empty database; the teardown deletes it again.
removeDatabase()

export default defineConfig({
  testDir: './e2e',
  outputDir: join(tmpdir(), 'studio-e2e-results'),
  globalTeardown: './e2e/teardown.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'uv run flask --app studio.app:create_app run --port 8000',
      cwd: '../backend',
      env: { STUDIO_DATABASE_URL: `sqlite:///${DATABASE_PATH}` },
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
