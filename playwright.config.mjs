import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.mjs',
  workers: 1,
  timeout: 60_000,
  expect: {timeout: 8_000},
  use: {
    baseURL: process.env.TEST_BASE_URL || 'http://127.0.0.1:48731',
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chromium',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_EXECUTABLE,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    }
  },
  webServer: process.env.TEST_BASE_URL ? undefined : {
    command: 'npm run preview -- --host 127.0.0.1 --port 48731 --strictPort',
    url: 'http://127.0.0.1:48731', reuseExistingServer: !process.env.CI
  }
})
