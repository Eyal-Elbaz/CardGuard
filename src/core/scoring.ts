export type Signal =
  | "top-level-card-field"
  | "untrusted-iframe-origin"
  | "cross-origin-form-action"
  | "insecure-form-action"
  | "hidden-card-field"
  | "overlaid-card-field"
  | "cross-origin-card-payload"
  | "typed-card-egress";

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
  const reasons = [...new Set(signals)];
  const score = reasons.reduce(
    (total, signal) => total + SIGNAL_SCORE_CONFIG.weights[signal],
    0,
  );

  return {
    score,
    level:
      score >= SIGNAL_SCORE_CONFIG.thresholds.danger
        ? "danger"
        : score >= SIGNAL_SCORE_CONFIG.thresholds.warn
          ? "warn"
          : "ok",
    reasons,
  };
}
