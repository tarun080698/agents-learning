import { defineConfig } from "@playwright/test";

const port = process.env.WEB_PORT ?? "4100";
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;

/**
 * Fixture specs (studio, pages, screenshots, a11y, perf, limits) need only the web app. journey.spec.ts drives the
 * real stack with a mock worker: run it with `pnpm e2e:mock`, which brings up its own web server and worker on an
 * isolated queue (E2E_BASE_URL points this config at it) and never touches a real worker. Without that stack, set
 * E2E_SKIP_JOURNEY=1.
 */
export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/.results",
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [["list"]],
  use: { baseURL, trace: "retain-on-failure", colorScheme: "light", actionTimeout: 15_000 },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "mobile", testMatch: /(studio|screenshots|a11y|social|perf|limits|journey|currency|ux|ground)\.spec\.ts/, use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: {
    command: "pnpm --filter @trip/web dev",
    url: `${baseURL}/login`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
