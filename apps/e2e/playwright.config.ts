import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests', outputDir: 'test-results', timeout: 90_000, expect: { timeout: 10_000 },
  // One after another: all tests use the same demo hospital.
  workers: 1, fullyParallel: false,
  // A test that passes only the second time is reported as "flaky", never hidden.
  retries: process.env.CI ? 1 : 0, forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_WEB ?? 'http://localhost:3000', actionTimeout: 10_000, viewport: { width: 1280, height: 850 },
    screenshot: 'only-on-failure', trace: 'retain-on-failure',
    // Another time zone than the hospital, so a mistake with local times is seen.
    timezoneId: 'America/New_York', locale: 'en-GB',
    launchOptions: process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {},
  },
});
