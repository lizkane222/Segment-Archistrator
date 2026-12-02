/*
 * Browser tests: the things jsdom cannot tell us, because they depend on real layout and real
 * pointer events. Run with `npm run test:e2e` (first time: `npx playwright install chromium`).
 *
 * Kept apart from the unit tests -- `*.spec.mjs` is not matched by vitest -- so the CodeBuild
 * pipeline, which has no browser, is unaffected.
 *
 * `PW_CHROMIUM` points at an existing Chromium binary, for machines that already have one.
 */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.mjs',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5199',
    viewport: { width: 1500, height: 900 },
    screenshot: 'only-on-failure',
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  webServer: {
    command: 'npx vite --port 5199 --strictPort',
    url: 'http://localhost:5199',
    reuseExistingServer: true,
  },
})
