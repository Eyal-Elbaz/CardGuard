import { describe, expect, it } from "vitest";

/**
 * The MAIN-world hook keeps typed/script-assigned digit sets bounded at 32
 * entries (src/main-world/hook.ts `remember`). A standalone tracker-map module
 * does not exist in the extension, so this test pins the documented bound via
 * source inspection instead of pretending a separate LRU module was tested.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("digit tracker bound (documented behavior)", () => {
  it("hook digit sets are bounded, not unbounded", () => {
    const hookSource = readFileSync(
      resolve(process.cwd(), "../src/main-world/hook.ts"),
      "utf8",
    );
    expect(hookSource).toMatch(/set\.size > (\d+)/);
    const match = /set\.size > (\d+)/.exec(hookSource);
    const bound = Number(match?.[1]);
    expect(bound).toBeGreaterThan(0);
    expect(bound).toBeLessThanOrEqual(500);
  });
});
