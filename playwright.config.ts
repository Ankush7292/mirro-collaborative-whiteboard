import { defineConfig } from '@playwright/test';

const SYNC_PORT = 4201;
const API_PORT = 4200;
const WEB_PORT = 5273;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      command: `SYNC_PORT=${SYNC_PORT} pnpm --filter @mirro/sync start`,
      url: `http://127.0.0.1:${SYNC_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `API_PORT=${API_PORT} SYNC_INTERNAL_URL=http://127.0.0.1:${SYNC_PORT} ENABLE_EVAL_HOOKS=true pnpm --filter @mirro/api start`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `SYNC_INTERNAL_URL=http://127.0.0.1:${SYNC_PORT} AI_PROVIDER=mock pnpm --filter @mirro/ai-worker start`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `VITE_API_TARGET=http://127.0.0.1:${API_PORT} VITE_SYNC_TARGET=ws://127.0.0.1:${SYNC_PORT} pnpm --filter @mirro/web exec vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: `http://127.0.0.1:${WEB_PORT}/login`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
