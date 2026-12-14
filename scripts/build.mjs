import { resolve } from "node:path";
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { build } from "vite";

const root = process.cwd();
const entries = [
  ["content", "src/content/index.ts"],
  ["background", "src/background/index.ts"],
  ["main-world", "src/main-world/index.ts"],
  ["popup", "index.html"],
  ["options", "options.html"],
];

// TEST-ONLY instrumentation flag. Release builds never set
// CARDGUARD_TEST_BUILD, so `__CARDGUARD_TEST__` is false and the test bridge
// is dead-code eliminated (verified by the CI job instrumentation-absence).
const testBuild = process.env.CARDGUARD_TEST_BUILD === "1";

// The trained ML artifact is copied into each bundle after the Vite builds
// (which empty their outDirs) so the background service worker can load it
// via chrome.runtime.getURL("ml/model/skimmer-rf.json"). The training
// pipeline itself never ships in the extension bundle.

for (const browser of ["chrome", "firefox"]) {
  for (const [index, [name, path]] of entries.entries()) {
    await build({
      configFile: false,
      mode: browser,
      root,
      publicDir: resolve(root, "public", browser),
      define: {
        __CARDGUARD_TEST__: testBuild ? "true" : "false",
      },
      build: {
        outDir: resolve(root, "dist", browser),
        emptyOutDir: index === 0,
        copyPublicDir: index === 0,
        rollupOptions: {
          input: resolve(root, path),
          output: {
            entryFileNames: `${name}.js`,
            format: "iife",
          },
        },
      },
    });
  }
}

const mlArtifact = resolve(root, "ml/model/skimmer-rf.json");
if (existsSync(mlArtifact)) {
  for (const browser of ["chrome", "firefox"]) {
    const targetDir = resolve(root, "dist", browser, "ml/model");
    await mkdir(targetDir, { recursive: true });
    await copyFile(mlArtifact, resolve(targetDir, "skimmer-rf.json"));
  }
}
