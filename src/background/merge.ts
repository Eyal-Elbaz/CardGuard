import { scoreSignals, type Signal, type SignalScore } from "../core";

export interface MergedSignals {
  signals: Signal[];
  score: SignalScore;
}

export function mergeSignals(
  existing: readonly Signal[],
  incoming: readonly Signal[],
): MergedSignals {
  const signals = [...new Set([...existing, ...incoming])];
  return { signals, score: scoreSignals(signals) };
}
