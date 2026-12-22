import { defineConfig, devices } from "@playwright/test";
import { ADMIN_URL, CHROMIUM, CI, RUN_DIR } from "./support/env";

export default defineConfig({
  testDir: ".",
  // Not *.test.ts or *.spec.ts: `bun test` would run those.
  testMatch: "**/*.e2e.ts",
  outputDir: `${RUN_DIR}/results`,
  globalSetup: "./support/global-setup.ts",
  // One at a time: the servers' logs are checked per test.
  workers: 1,
  retries: CI ? 1 : 0,
  forbidOnly: !!CI,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["./support/retry-report.ts"], ...(CI ? ([["github"], ["html", { open: "never", outputFolder: `${RUN_DIR}/report` }]] as const) : [])],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: ADMIN_URL,
    viewport: { width: 1440, height: 1000 },
    trace: CI ? "on-first-retry" : "off",
    screenshot: "only-on-failure",
    launchOptions: CHROMIUM ? { executablePath: CHROMIUM } : {},
  },
});
