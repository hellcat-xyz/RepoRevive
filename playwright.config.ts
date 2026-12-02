import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests (`npm run test:e2e`). They run the production Next.js build and replay a recorded real run
 * through mocked `/api/resurrections/*` routes, so they need no database, worker or Docker. They test the UI
 * only; repair behaviour is covered by the Vitest pipeline and Docker integration tests.
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // Builds into its own folder, so a running `next dev` (which owns `.next`) cannot interfere.
    command: `npx next build && npx next start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      NEXT_DIST_DIR: '.next-e2e',
      // The real-API validation test sends several requests per project; keep the per-IP limit out of the way.
      RATE_LIMIT_PER_MINUTE: '1000',
      // Never contacted: every API call the pages make is intercepted. Only config parsing needs a value.
      DATABASE_URL: 'postgresql://e2e:e2e@127.0.0.1:1/e2e',
      GITHUB_APP_CLIENT_ID: '',
      GITHUB_APP_CLIENT_SECRET: '',
      GITHUB_APP_SLUG: '',
      APP_BASE_URL: '',
      SESSION_SECRET: '',
      TOKEN_ENCRYPTION_KEY: '',
    },
  },
});
