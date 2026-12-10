export type Signal =
  | "top-level-card-field"
  | "untrusted-iframe-origin"
  | "cross-origin-form-action"
  | "insecure-form-action"
  | "hidden-card-field"
  | "overlaid-card-field"
  | "cross-origin-card-payload"
  | "typed-card-egress"
  | "domain-age-under-30-days"
  | "domain-age-under-90-days"
  | "lookalike-domain"
  | "brand-domain-mismatch"
  | "blocklisted-domain"
  | "safe-browsing-match"
  | "denylisted-domain"
  | "missing-support-links"
  | "urgency-text";

export type SignalLevel = "ok" | "warn" | "danger";

export interface SignalScore {
  score: number;
  level: SignalLevel;
  reasons: Signal[];
}

export const SIGNAL_SCORE_CONFIG = {
  weights: {
    "top-level-card-field": 3,
    "untrusted-iframe-origin": 4,
    "cross-origin-form-action": 3,
    "insecure-form-action": 4,
    "hidden-card-field": 4,
    "overlaid-card-field": 3,
    "cross-origin-card-payload": 3,
    "typed-card-egress": 5,
    "domain-age-under-30-days": 5,
    "domain-age-under-90-days": 2,
    "lookalike-domain": 4,
    "brand-domain-mismatch": 3,
    "blocklisted-domain": 5,
    "safe-browsing-match": 5,
    "denylisted-domain": 5,
    "missing-support-links": 1,
    "urgency-text": 1,
  },
  thresholds: {
    warn: 2,
    danger: 5,
  },
} satisfies {
  weights: Record<Signal, number>;
  thresholds: { warn: number; danger: number };
};

export function scoreSignals(signals: readonly Signal[]): SignalScore {
  return scoreSignalsWithThresholds(signals, SIGNAL_SCORE_CONFIG.thresholds);
}

export function scoreSignalsWithThresholds(
  signals: readonly Signal[],
  thresholds: { warn: number; danger: number },
): SignalScore {
  const reasons = [...new Set(signals)];
  const score = reasons.reduce(
    (total, signal) => total + SIGNAL_SCORE_CONFIG.weights[signal],
    0,
  );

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

export function thresholdsForSensitivity(sensitivity: number): {
  warn: number;
  danger: number;
} {
  const clamped = Math.max(0, Math.min(100, Math.round(sensitivity)));
  return {
    warn: Math.round(6 - (clamped / 100) * 5),
    danger: Math.round(12 - (clamped / 100) * 7),
  };
}
