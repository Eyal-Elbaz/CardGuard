import { describe, expect, it } from "vitest";
import { mergeSignals } from "../src/background/merge";

describe("mergeSignals", () => {
  it("merges distinct content and network signals without duplicates", () => {
    const existing = ["top-level-card-field", "hidden-card-field"] as const;
    const incoming = [
      "hidden-card-field",
      "cross-origin-card-payload",
    ] as const;

    expect(mergeSignals(existing, incoming)).toEqual({
      signals: [
        "top-level-card-field",
        "hidden-card-field",
        "cross-origin-card-payload",
      ],
      score: {
        score: 10,
        level: "danger",
        reasons: [
          "top-level-card-field",
          "hidden-card-field",
          "cross-origin-card-payload",
        ],
      },
    });
    expect(existing).toEqual(["top-level-card-field", "hidden-card-field"]);
  });

  it("returns an ok score for empty state", () => {
    expect(mergeSignals([], [])).toEqual({
      signals: [],
      score: { score: 0, level: "ok", reasons: [] },
    });
  });
});
