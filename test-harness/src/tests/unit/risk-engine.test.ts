import { describe, expect, it } from "vitest";
import {
  scoreSignals,
  scoreSignalsForSensitivity,
  thresholdsForSensitivity,
  type Signal,
} from "../../../../src/core/scoring";
import { SIGNAL_SCORE_CONFIG } from "../../../../src/core/scoring";
import { normalizeSettings, DEFAULT_SETTINGS } from "../../../../src/core/settings";

/**
 * Unit tests over the REAL risk engine (src/core/scoring). Run without a
 * browser; part of the CI PR gate.
 */
describe("risk engine tiers", () => {
  it("counts only distinct signals", () => {
    const score = scoreSignals([
      "typed-card-egress",
      "typed-card-egress",
      "hidden-card-field",
    ]);
    expect(score.reasons).toEqual(["typed-card-egress", "hidden-card-field"]);
    expect(score.score).toBe(10);
  });

  it("keeps typed-card-egress meaningful at every sensitivity", () => {
    for (const sensitivity of [0, 25, 50, 75, 100]) {
      const level = scoreSignalsForSensitivity(["typed-card-egress"], sensitivity).level;
      expect(level === "warn" || level === "danger").toBe(true);
    }
    expect(scoreSignalsForSensitivity(["typed-card-egress"], 50).level).toBe("danger");
  });

  it("never lets weak contextual evidence alone reach danger", () => {
    for (const sensitivity of [0, 25, 50, 75, 100]) {
      const score = scoreSignalsForSensitivity(
        ["missing-support-links", "urgency-text", "domain-age-under-90-days"],
        sensitivity,
      );
      expect(score.level).not.toBe("danger");
    }
  });

  it("gates low-tier signals below the sensitivity cutoff", () => {
    const cutoff = 30;
    const signals: Signal[] = ["missing-support-links", "urgency-text"];
    expect(scoreSignalsForSensitivity(signals, cutoff - 1).score).toBe(0);
    expect(scoreSignalsForSensitivity(signals, cutoff).score).toBe(2);
  });

  it("escalates hidden + overlaid collection to danger at minimum sensitivity", () => {
    expect(
      scoreSignalsForSensitivity(["hidden-card-field", "overlaid-card-field"], 0).level,
    ).toBe("danger");
  });

  it("monotonic sensitivity: level never decreases with more signals", () => {
    const low = scoreSignalsForSensitivity(["untrusted-iframe-origin"], 0);
    const high = scoreSignalsForSensitivity(
      ["untrusted-iframe-origin", "insecure-form-action"],
      100,
    );
    const order = { ok: 0, warn: 1, danger: 2 };
    expect(order[high.level]).toBeGreaterThanOrEqual(order[low.level]);
  });

  it("maps thresholds linearly and clamps", () => {
    expect(thresholdsForSensitivity(0)).toEqual({ warn: 3, danger: 7 });
    expect(thresholdsForSensitivity(50)).toEqual({ warn: 2, danger: 6 });
    expect(thresholdsForSensitivity(100)).toEqual({ warn: 1, danger: 5 });
    expect(thresholdsForSensitivity(1000)).toEqual(thresholdsForSensitivity(100));
  });

  it("covers every known signal with a tier and weight", () => {
    const signals: Signal[] = [
      "top-level-card-field",
      "untrusted-iframe-origin",
      "cross-origin-form-action",
      "insecure-form-action",
      "hidden-card-field",
      "overlaid-card-field",
      "cross-origin-card-payload",
      "typed-card-egress",
      "domain-age-under-30-days",
      "domain-age-under-90-days",
      "lookalike-domain",
      "brand-domain-mismatch",
      "blocklisted-domain",
      "safe-browsing-match",
      "denylisted-domain",
      "missing-support-links",
      "urgency-text",
    ];
    for (const signal of signals) {
      expect(SIGNAL_SCORE_CONFIG.tiers[signal]).toBeDefined();
      expect(SIGNAL_SCORE_CONFIG.weights[signal]).toBeGreaterThan(0);
    }
  });
});

describe("settings normalization", () => {
  it("defaults are privacy-safe (external lookups off)", () => {
    expect(DEFAULT_SETTINGS.rdapEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.safeBrowsingEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.safeBrowsingApiKey).toBe("");
  });

  it("clamps sensitivity and normalizes lists", () => {
    const settings = normalizeSettings({
      sensitivity: 250,
      allowlist: [" EXAMPLE.com ", "example.com", ""],
      denylist: "not-a-list",
    });
    expect(settings.sensitivity).toBe(100);
    expect(settings.allowlist).toEqual(["example.com"]);
    expect(settings.denylist).toEqual([]);
  });
});
