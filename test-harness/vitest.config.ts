import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/tests/unit/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["../src/core/**/*.ts", "../src/main-world/*.ts"],
      reportsDirectory: "reports/coverage",
    },
  },
});
