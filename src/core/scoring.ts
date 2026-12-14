export type Signal =
  | "top-level-card-field"
  | "untrusted-iframe-origin"
  | "cross-origin-form-action"
  | "insecure-form-action"
  | "hidden-card-field"
  | "overlaid-card-field"
  | "cross-origin-card-payload"
  | "same-domain-card-payload"
  | "typed-card-egress"
  | "domain-age-under-30-days"
  | "domain-age-under-90-days"
  | "lookalike-domain"
  | "brand-domain-mismatch"
  | "blocklisted-domain"
  | "safe-browsing-match"
  | "denylisted-domain"
  | "dns-anomaly"
  | "ml-risk"
  | "missing-support-links"
  | "urgency-text";

export type SignalLevel = "ok" | "warn" | "danger";

export type SignalTier = "high" | "medium" | "low";

export interface SignalScore {
  score: number;
  level: SignalLevel;
  reasons: Signal[];
}

export const SIGNAL_SCORE_CONFIG = {
  tiers: {
    "typed-card-egress": "high",
    "blocklisted-domain": "high",
    "safe-browsing-match": "high",
    "denylisted-domain": "high",
    "dns-anomaly": "medium",
    "ml-risk": "medium",
    "hidden-card-field": "high",
    "overlaid-card-field": "high",
    "lookalike-domain": "high",
    "untrusted-iframe-origin": "medium",
    "cross-origin-card-payload": "medium",
    "same-domain-card-payload": "medium",
    "insecure-form-action": "medium",
    "cross-origin-form-action": "medium",
    "brand-domain-mismatch": "medium",
    "top-level-card-field": "medium",
    "domain-age-under-30-days": "medium",
    "domain-age-under-90-days": "low",
    "missing-support-links": "low",
    "urgency-text": "low",
  } satisfies Record<Signal, SignalTier>,
  weights: {
    "typed-card-egress": 6,
    "blocklisted-domain": 5,
    "safe-browsing-match": 5,
    "denylisted-domain": 5,
    "dns-anomaly": 4,
    "ml-risk": 3,
    "hidden-card-field": 4,
    "overlaid-card-field": 3,
    "lookalike-domain": 4,
    "untrusted-iframe-origin": 4,
    "cross-origin-card-payload": 4,
    "same-domain-card-payload": 2,
    "insecure-form-action": 4,
    "cross-origin-form-action": 3,
    "brand-domain-mismatch": 3,
    "top-level-card-field": 2,
    "domain-age-under-30-days": 3,
    "domain-age-under-90-days": 1,
    "missing-support-links": 1,
    "urgency-text": 1,
  } satisfies Record<Signal, number>,
};

/** Low-tier signals are ignored entirely at or below this sensitivity. */
export const LOW_TIER_MIN_SENSITIVITY = 30;

/**
 * Sensitivity maps to thresholds: a strong signal such as typed-card-egress
 * (6 points) stays a meaningful warning even at low sensitivity, while weak
 * contextual signals (capped at 2 points combined) can warn but never reach
 * danger by themselves.
 */
export function thresholdsForSensitivity(sensitivity: number): {
  warn: number;
  danger: number;
} {
  const clamped = Math.max(0, Math.min(100, Math.round(sensitivity)));
  return {
    warn: Math.round(3 - (clamped / 100) * 2),
    danger: Math.round(7 - (clamped / 100) * 2),
  };
}

export function scoreSignals(signals: readonly Signal[]): SignalScore {
  return scoreSignalsForSensitivity(signals, 50);
}

export function scoreSignalsForSensitivity(
  signals: readonly Signal[],
  sensitivity: number,
): SignalScore {
  const reasons = [...new Set(signals)].filter(
    (signal) =>
      SIGNAL_SCORE_CONFIG.tiers[signal] !== "low" ||
      sensitivity >= LOW_TIER_MIN_SENSITIVITY,
  );
  const score = reasons.reduce(
    (total, signal) => total + SIGNAL_SCORE_CONFIG.weights[signal],
    0,
  );
  const thresholds = thresholdsForSensitivity(sensitivity);

  return {
    score,
    level:
      score >= thresholds.danger
        ? "danger"
        : score >= thresholds.warn
          ? "warn"
          : "ok",
    reasons,
  };
}
