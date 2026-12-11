import { defineConfig } from "@playwright/test";

/**
 * CardGuard red-team harness.
 *
 * PR suite:    bun run e2e:pr   (tests tagged @pr — TPR smoke + FPR smoke)
 * Full run:    bun run e2e      (TPR, full FPR corpus, state, frames,
 *                                perf, resilience, evasion, instrumentation)
 *
 * All fixtures and destinations are 127.0.0.1. The extension must be built
 * with `bun run build:test` (CARDGUARD_TEST_BUILD=1) so the SW log bridge is
 * compiled in; the release build never contains it (see CI job
 * instrumentation-absence).
 */
export default defineConfig({
  testDir: "./src/tests",
  testMatch: /.*\.spec\.ts$/,
  timeout: 60_000,
  workers: 1,
  retries: 0,
  fullyParallel: false,
  reporter: [
    ["list"],
    ["json", { outputFile: "reports/pw.json" }],
  ],
  webServer: {
    command: "bun src/server/harness.ts",
    url: "http://127.0.0.1:4173/health",
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },
  use: {
    browserName: "chromium",
  },
});
