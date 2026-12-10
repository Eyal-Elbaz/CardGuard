import { describe, expect, it } from "vitest";
import { scoreSignals } from "../src/core/scoring";

describe("scoreSignals", () => {
  it("returns a low assessment when there are no signals", () => {
    expect(scoreSignals([])).toEqual({ level: "low", score: 0 });
  });

  it("does not count duplicate signals more than once", () => {
    expect(
      scoreSignals(["insecure-form-action", "insecure-form-action"]),
    ).toEqual({ level: "review", score: 4 });
  });

  it("raises a high assessment when multiple signals are present", () => {
    expect(
      scoreSignals(["insecure-form-action", "cross-origin-form-action"]),
    ).toEqual({ level: "high", score: 7 });
  });
});
