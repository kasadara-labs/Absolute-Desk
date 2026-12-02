import { defineConfig, devices } from '@playwright/test';

// Browser end-to-end tests run against a running stack (see docs/testing.md):
// the application with the mock identity provider, never against production.
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The disposable Compose test network uses plain HTTP between containers; stop Chromium from
    // auto-upgrading those requests to HTTPS. Production is always served over HTTPS.
    launchOptions: { args: ['--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,HttpsFirstModeV2'] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
