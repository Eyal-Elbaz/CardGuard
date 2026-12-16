import { describe, expect, it } from "vitest";
import { assessOverlay, type OverlaySample } from "../src/core/overlay";
import { isKnownDomain } from "../src/core/known-domains";

function sample(
  covered: boolean,
  painted: boolean,
  associated = false,
): OverlaySample {
  return { covered, painted, associated };
}

describe("assessOverlay", () => {
  it("does not flag single-point or decorative coverage", () => {
    // A floating dock covers only the bottom edge of a field.
    const samples = [
      sample(false, false),
      sample(false, false),
      sample(false, false),
      sample(false, false),
      sample(true, true),
    ];
    expect(assessOverlay(samples, false).overlaid).toBe(false);
  });

  it("ignores associated elements (labels, ancestors, CardGuard badge)", () => {
    // Floating-label design: label sits over the field at every point.
    const samples = Array.from({ length: 5 }, () => sample(true, true, true));
    expect(assessOverlay(samples, false).overlaid).toBe(false);
  });

  it("flags substantial painted coverage on untrusted domains", () => {
    // Opaque modal backdrop covering 3 of 5 sample points.
    const samples = [
      sample(true, true),
      sample(true, true),
      sample(true, true),
      sample(false, false),
      sample(false, false),
    ];
    expect(assessOverlay(samples, false).overlaid).toBe(true);
  });

  it("requires nearly full coverage for invisible interceptors", () => {
    // Transparent but click-intercepting elements must cover 4 of 5 points.
    const four = [
      sample(true, false),
      sample(true, false),
      sample(true, false),
      sample(true, false),
      sample(false, false),
    ];
    const three = [...four.slice(0, 3), sample(false, false)];
    expect(assessOverlay(four, false).overlaid).toBe(true);
    expect(assessOverlay(three, false).overlaid).toBe(false);
  });

  it("requires full coverage on trusted domains", () => {
    const partial = [
      sample(true, true),
      sample(true, true),
      sample(true, true),
      sample(true, true),
      sample(false, false),
    ];
    expect(assessOverlay(partial, true).overlaid).toBe(false);

    const full = partial.map(() => sample(true, true));
    expect(assessOverlay(full, true).overlaid).toBe(true);
  });

  it("returns an empty assessment for zero-size fields", () => {
    expect(assessOverlay([], false)).toEqual({
      overlaid: false,
      coveredPoints: 0,
      sampledPoints: 0,
    });
  });
});

describe("isKnownDomain", () => {
  it("recognizes well-known service domains case-insensitively", () => {
    expect(isKnownDomain("chatgpt.com")).toBe(true);
    expect(isKnownDomain("ChatGPT.COM")).toBe(true);
    expect(isKnownDomain("apple.com")).toBe(true);
  });

  it("does not trust lookalikes or subdomain-only strings", () => {
    expect(isKnownDomain("chatgpt.com.evil.io")).toBe(false);
    expect(isKnownDomain("notchatgpt.com")).toBe(false);
    expect(isKnownDomain("evil-chatgpt.com")).toBe(false);
  });
});
