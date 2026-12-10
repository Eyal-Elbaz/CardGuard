import { resolve } from "node:path";
import { build } from "vite";

const root = process.cwd();
const entries = [
  ["content", "src/content/index.ts"],
  ["background", "src/background/index.ts"],
  ["main-world", "src/main-world/index.ts"],
  ["popup", "index.html"],
  ["options", "options.html"],
];

for (const browser of ["chrome", "firefox"]) {
  for (const [index, [name, path]] of entries.entries()) {
    await build({
      configFile: false,
      mode: browser,
      root,
      publicDir: resolve(root, "public", browser),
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
