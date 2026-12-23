import { defineConfig, devices } from "@playwright/test";
import { API, CONSOLE, PORTS } from "./e2e/env";

/**
 * Smoke tests against the real server and console. Build both first, then:
 *   TEST_POSTGRES_URL=… TEST_REDIS_URL=… pnpm --filter @mavio/web test:e2e
 * Set PW_CHANNEL=chrome to use the installed Chrome instead of Playwright's.
 */
export default defineConfig({
  testDir: "./e2e",
  // One story told in order: each step needs the state left by the one before.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: CONSOLE, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL } }],
  webServer: [
    {
      command: "node e2e/serve.mjs",
      url: `${API}/readyz`,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      env: { E2E_API_PORT: String(PORTS.api), E2E_CONSOLE_URL: CONSOLE },
    },
    { command: `pnpm exec next start -p ${PORTS.console}`, url: `${CONSOLE}/login`, env: { MAVIO_API_URL: API } },
  ],
});
