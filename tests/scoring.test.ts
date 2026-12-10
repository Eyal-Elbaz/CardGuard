import { describe, expect, it } from "vitest";
import { scoreSignals } from "../src/core/scoring";

describe("scoreSignals", () => {
  it("returns ok when there are no signals", () => {
    expect(scoreSignals([])).toEqual({ level: "ok", score: 0, reasons: [] });
  });

  it("does not count duplicate signals more than once", () => {
    expect(
      scoreSignals(["insecure-form-action", "insecure-form-action"]),
    ).toEqual({
      level: "warn",
      score: 4,
      reasons: ["insecure-form-action"],
    });
  });

  it("raises a danger assessment and preserves distinct reasons", () => {
    expect(
      scoreSignals(["insecure-form-action", "cross-origin-form-action"]),
    ).toEqual({
      level: "danger",
      score: 7,
      reasons: ["insecure-form-action", "cross-origin-form-action"],
    });
  });
});
