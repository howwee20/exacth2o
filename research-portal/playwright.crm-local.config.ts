import { defineConfig } from '@playwright/test';

// The sales pipeline against the isolated local backend (scripts/crm-local/start.sh), not the
// fake backend the other browser tests use. Nothing here starts or reaches a hosted service.
//   EXACTH2O_CRM_LOCAL_DIR=<dir> ../scripts/crm-local/start.sh
//   npx vite --mode crmlocal --host 127.0.0.1 --port 4760 --strictPort
//   EXACTH2O_CRM_LOCAL_ACCOUNTS=<dir>/accounts.env npx playwright test -c playwright.crm-local.config.ts
export default defineConfig({
  testDir: './browser-tests', testMatch: /\.crm-local\.ts$/, timeout: 90000, expect: { timeout: 15000 },
  fullyParallel: false, workers: 1, retries: 0, outputDir: 'test-results/crm-local',
  reporter: [['list']],
  use: { baseURL: process.env.EXACTH2O_CRM_LOCAL_PORTAL || 'http://127.0.0.1:4760', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/Detroit', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
