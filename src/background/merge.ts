import {
  scoreSignalsWithThresholds,
  thresholdsForSensitivity,
  type Signal,
  type SignalScore,
} from "../core";

export interface MergedSignals {
  signals: Signal[];
  score: SignalScore;
}

export function mergeSignals(
  existing: readonly Signal[],
  incoming: readonly Signal[],
  sensitivity = 50,
): MergedSignals {
  const signals = [...new Set([...existing, ...incoming])];
  return {
    signals,
    score: scoreSignalsWithThresholds(
      signals,
      thresholdsForSensitivity(sensitivity),
    ),
  };
}
