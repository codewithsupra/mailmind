import { defineConfig } from '@playwright/test';

/**
 * Browser tests drive the real UI through the demo mailbox, so they need no Google account.
 * E2E_BASE_URL defaults to the live deployment; point it at a local `npm run dev` (with a seeded database) to test a branch.
 * CHROMIUM_PATH optionally selects an already installed Chromium instead of the one `playwright install` downloads.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  // The demo allows 12 new sessions an hour in total, so run serially and keep sessions to a minimum.
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'https://mailmind-iota.vercel.app',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
});
