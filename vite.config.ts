import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  const browser = mode === "firefox" ? "firefox" : "chrome";

  return {
    publicDir: resolve(__dirname, "public", browser),
    build: {
      outDir: resolve(__dirname, "dist", browser),
    },
    test: {
      include: ["tests/**/*.test.ts", "ml/**/*.test.ts"],
    },
  };
});
