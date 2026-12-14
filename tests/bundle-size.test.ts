import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The MAIN-world bundle runs on every page at document_start; it must stay
 * tiny. Guards against accidental barrel pulls (e.g. tldts via ../core).
 */
describe("main-world bundle size", () => {
  it("stays under 20 KB (concrete imports only)", () => {
    const path = resolve(process.cwd(), "dist/chrome/main-world.js");
    if (!existsSync(path)) {
      // CI builds before testing; skip locally when no bundle exists.
      return;
    }
    expect(statSync(path).size).toBeLessThan(20_000);
  });
});
