import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverDir = path.resolve(__dirname, '..', 'server');

const E2E_API_PORT = process.env.E2E_API_PORT || '5005';
const E2E_CLIENT_PORT = process.env.E2E_CLIENT_PORT || '5174';
const E2E_API_ORIGIN = `http://localhost:${E2E_API_PORT}`;
const E2E_CLIENT_URL = `http://localhost:${E2E_CLIENT_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: E2E_CLIENT_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'node scripts/e2eServer.js',
      cwd: serverDir,
      url: `${E2E_API_ORIGIN}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        FLOWPILOT_E2E_FIXTURE_MODE: 'true',
        PORT: E2E_API_PORT,
        CLIENT_URL: E2E_CLIENT_URL,
        BILLING_PROVIDER: 'mock',
        AI_PROVIDER: 'mock',
        AI_MODEL: 'gpt-4o-mini',
      },
    },
    {
      command: `npx vite --port ${E2E_CLIENT_PORT} --strictPort`,
      cwd: __dirname,
      url: E2E_CLIENT_URL,
      reuseExistingServer: false,
      timeout: 45_000,
      env: {
        ...process.env,
        VITE_API_URL: `${E2E_API_ORIGIN}/api`,
      },
    },
  ],
});
