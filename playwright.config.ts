import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * End-to-end tests run the real server, the built dashboard and the simulated Discord
 * (`npm run sandbox`) with a fresh embedded database. Nothing connects to the real Discord.
 * Build the dashboard first: `npm run build -w @forge/web`.
 */
const PORT = Number(process.env.E2E_PORT ?? 3091);
const dataDir = path.join(tmpdir(), `forge-e2e-${Date.now()}`);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 900 } } }],
  webServer: {
    command: 'npx tsx src/sandbox.ts',
    cwd: path.join(import.meta.dirname, 'apps/server'),
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PORT: String(PORT), FAKE_DISCORD_PORT: String(PORT + 900), DATA_DIR: dataDir, LOG_LEVEL: 'warn', API_RATE_LIMIT_PER_MINUTE: '5000', SANDBOX_DEMO_STATS: process.env.SCREENSHOTS ? '1' : '0', PUBLIC_URL: `http://localhost:${PORT}` },
  },
});
