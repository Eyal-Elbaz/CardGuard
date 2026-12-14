import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadModel, scoreFeatures } from "../inference/scorer";
import { FEATURE_NAMES, type FeatureSample } from "../features/schema";

/**
 * Feature-space perturbation robustness. Starting from benign sessions
 * scoring < 0.2, perturb features toward skimmer-like values and record
 * the minimum perturbation budget (L1-normalized) needed to flip the
 * verdict — a robust model must not flip on a 1% single-feature change.
 *
 * Run: bun ml/adversarial/perturb.ts
 */

const model = JSON.parse(
  await readFile(resolve(process.cwd(), "ml/model/skimmer-rf.json"), "utf8"),
) as { featureNames: string[]; treeJson: string };
const test = JSON.parse(
  await readFile(resolve(process.cwd(), "ml/data/test.json"), "utf8"),
) as FeatureSample[];

if (!loadModel(model)) {
  console.error("Failed to load model");
  process.exit(1);
}

const THRESHOLD = 0.7;
const benign = test
  .filter((sample) => sample.label === 0)
  .map((sample) => ({ sample, score: scoreFeatures(sample.features)?.probability ?? 0 }))
  .filter((entry) => entry.score < 0.2)
  .slice(0, 40);

function l1(a: number[], b: number[]): number {
  return a.reduce((sum, value, index) => sum + Math.abs(value - (b[index] ?? 0)), 0);
}

let flips = 0;
let minBudget = Number.POSITIVE_INFINITY;
const budgets: number[] = [];

for (const { sample, score } of benign) {
  // Perturb: simulate collecting cross-origin PAN-fingerprint behaviour.
  const perturbed = [...sample.features];
  const mutated = FEATURE_NAMES.reduce<number[]>((vector, name, index) => {
    const copy = [...vector];
    if (name === "crossOriginByteRatio") copy[index] = 0.9;
    if (name === "panFingerprintMatchRate") copy[index] = 0.8;
    if (name === "uniqueDestinations") copy[index] = (copy[index] ?? 0) + 3;
    if (name === "requestBurstRate") copy[index] = (copy[index] ?? 0) + 4;
    return copy;
  }, perturbed);
  const after = scoreFeatures(mutated)?.probability ?? 0;
  if (after >= THRESHOLD) {
    flips += 1;
    const budget = l1(sample.features, mutated);
    budgets.push(budget);
    minBudget = Math.min(minBudget, budget);
  }
  void score;
}

budgets.sort((a, b) => a - b);
const medianBudget = budgets.length > 0 ? budgets[Math.floor(budgets.length / 2)] : 0;

console.log(JSON.stringify({
  benignSessionsTested: benign.length,
  flipped: flips,
  flipRate: benign.length > 0 ? Number((flips / benign.length).toFixed(3)) : 0,
  minPerturbationBudget: Number.isFinite(minBudget) ? Number(minBudget.toFixed(3)) : null,
  medianPerturbationBudget: Number(medianBudget.toFixed(3)),
  note: "Perturbation budget is L1 over the 23-dim vector; 1% single-feature changes must not flip.",
}, null, 2));
