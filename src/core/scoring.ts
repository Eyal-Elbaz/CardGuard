export type RiskSignal =
  | "cross-origin-form-action"
  | "insecure-form-action"
  | "hidden-card-field"
  | "unexpected-script-origin";

export type RiskLevel = "low" | "review" | "high";

export interface RiskAssessment {
  level: RiskLevel;
  score: number;
}

const signalWeights: Record<RiskSignal, number> = {
  "cross-origin-form-action": 3,
  "insecure-form-action": 4,
  "hidden-card-field": 2,
  "unexpected-script-origin": 2,
};

export function scoreSignals(signals: readonly RiskSignal[]): RiskAssessment {
  const score = [...new Set(signals)].reduce(
    (total, signal) => total + signalWeights[signal],
    0,
  );

  return {
    level: score >= 5 ? "high" : score >= 2 ? "review" : "low",
    score,
  };
}
