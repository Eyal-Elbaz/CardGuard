import { describe, expect, it } from "vitest";
import {
  LOW_TIER_MIN_SENSITIVITY,
  SIGNAL_SCORE_CONFIG,
  scoreSignals,
  scoreSignalsForSensitivity,
  thresholdsForSensitivity,
} from "../src/core/scoring";
import type { Signal } from "../src/core/scoring";

describe("thresholdsForSensitivity", () => {
  it("maps sensitivity to warning and danger thresholds", () => {
    expect(thresholdsForSensitivity(0)).toEqual({ warn: 3, danger: 7 });
    expect(thresholdsForSensitivity(50)).toEqual({ warn: 2, danger: 6 });
    expect(thresholdsForSensitivity(100)).toEqual({ warn: 1, danger: 5 });
  });

  it("clamps out-of-range sensitivity values", () => {
    expect(thresholdsForSensitivity(-20)).toEqual(thresholdsForSensitivity(0));
    expect(thresholdsForSensitivity(140)).toEqual(
      thresholdsForSensitivity(100),
    );
  });
});

describe("high-confidence evidence", () => {
  it("keeps typed-card-egress effective at every sensitivity", () => {
    expect(scoreSignalsForSensitivity(["typed-card-egress"], 0).level).toBe(
      "warn",
    );
    expect(scoreSignalsForSensitivity(["typed-card-egress"], 50).level).toBe(
      "danger",
    );
    expect(scoreSignalsForSensitivity(["typed-card-egress"], 100).level).toBe(
      "danger",
    );
  });

  it("escalates hidden or overlaid collection to danger at low sensitivity", () => {
    const low = thresholdsForSensitivity(0);
    expect(scoreSignalsForSensitivity(["hidden-card-field", "overlaid-card-field"], 0)).toEqual({
      score: 7,
      level: "danger",
      reasons: ["hidden-card-field", "overlaid-card-field"],
    });
    expect(low.danger).toBe(7);
  });

  it("warns for known-malicious domains at minimum sensitivity", () => {
    expect(scoreSignalsForSensitivity(["blocklisted-domain"], 0).level).toBe(
      "warn",
    );
    expect(
      scoreSignalsForSensitivity(["safe-browsing-match"], 100).level,
    ).toBe("danger");
  });
});

describe("medium-confidence evidence", () => {
  it("never lets a single medium signal reach danger at low sensitivity", () => {
    const mediumSignals = [
      "untrusted-iframe-origin",
      "cross-origin-card-payload",
      "insecure-form-action",
      "cross-origin-form-action",
      "brand-domain-mismatch",
      "top-level-card-field",
      "domain-age-under-30-days",
    ] as const satisfies readonly Signal[];

    for (const signal of mediumSignals) {
      expect(
        scoreSignalsForSensitivity([signal], 0).level,
        `${signal} at sensitivity 0`,
      ).not.toBe("danger");
    }
  });

  it("warns for medium signals at minimum sensitivity except the weakest", () => {
    expect(
      scoreSignalsForSensitivity(["untrusted-iframe-origin"], 0).level,
    ).toBe("warn");
    expect(scoreSignalsForSensitivity(["insecure-form-action"], 0).level).toBe(
      "warn",
    );
    expect(scoreSignalsForSensitivity(["cross-origin-form-action"], 0).level).toBe(
      "warn",
    );
    // The weakest payment-context signal stays quiet at minimum sensitivity.
    expect(scoreSignalsForSensitivity(["top-level-card-field"], 0).level).toBe(
      "ok",
    );
  });

  it("combines payment-context signals into danger at default sensitivity", () => {
    expect(
      scoreSignals(["insecure-form-action", "cross-origin-form-action"]),
    ).toEqual({
      score: 7,
      level: "danger",
      reasons: ["insecure-form-action", "cross-origin-form-action"],
    });
  });
});

describe("low-confidence contextual evidence", () => {
  it("ignores weak contextual signals at or below the low-tier cutoff", () => {
    expect(
      scoreSignalsForSensitivity(
        ["missing-support-links", "urgency-text", "domain-age-under-90-days"],
        LOW_TIER_MIN_SENSITIVITY - 1,
      ),
    ).toEqual({ score: 0, level: "ok", reasons: [] });
  });

  it("counts weak contextual signals once sensitivity is high enough", () => {
    const signals: Signal[] = [
      "missing-support-links",
      "urgency-text",
      "domain-age-under-90-days",
    ];
    expect(scoreSignalsForSensitivity(signals, 50).score).toBe(3);
    expect(scoreSignalsForSensitivity(signals, 50).level).toBe("warn");
  });

  it("never lets weak evidence alone produce a danger assessment", () => {
    for (const sensitivity of [0, 25, 50, 75, 100]) {
      const score = scoreSignalsForSensitivity(
        ["missing-support-links", "urgency-text", "domain-age-under-90-days"],
        sensitivity,
      );
      expect(score.level, `sensitivity ${sensitivity}`).not.toBe("danger");
    }
  });
});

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

  it("scores the default sensitivity as 50", () => {
    expect(scoreSignals(["typed-card-egress"])).toEqual(
      scoreSignalsForSensitivity(["typed-card-egress"], 50),
    );
  });

  it("weights the contextual top-level-card-field signal at 1", () => {
    expect(SIGNAL_SCORE_CONFIG.weights["top-level-card-field"]).toBe(1);
    // A lone contextual signal stays below the warn floor at low sensitivity.
    expect(scoreSignalsForSensitivity(["top-level-card-field"], 0).level).toBe("ok");
  });
});
