import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadModel, scoreFeatures } from "../inference/scorer";
import type { FeatureSample } from "../features/schema";

/**
 * Held-out evaluation. Reports TPR/FPR/precision/recall/F1 at the
 * calibrated thresholds from ml/model/thresholds.json (bands 0.4/0.7),
 * plus a score histogram and the unseen-variant subset breakdown.
 *
 * Run: bun ml/train/evaluate.ts   (npm run ml:eval)
 */

interface Thresholds {
  silentBelow: number;
  passiveBelow: number;
}

async function loadJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

const model = await loadJson<{ featureNames: string[]; treeJson: string }>(
  resolve(process.cwd(), "ml/model/skimmer-rf.json"),
);
const thresholds = await loadJson<Thresholds>(
  resolve(process.cwd(), "ml/model/thresholds.json"),
);
const test = await loadJson<FeatureSample[]>(
  resolve(process.cwd(), "ml/data/test.json"),
);

if (!loadModel(model)) {
  console.error("Failed to load serialized model");
  process.exit(1);
}

interface Bucket {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
}

function evaluate(samples: FeatureSample[]): Bucket {
  const bucket: Bucket = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const sample of samples) {
    const score = scoreFeatures(sample.features);
    const probability = score?.probability ?? 0;
    const alerted = probability >= thresholds.passiveBelow;
    const actual = sample.label === 1;
    if (alerted && actual) bucket.tp += 1;
    else if (alerted && !actual) bucket.fp += 1;
    else if (!alerted && actual) bucket.fn += 1;
    else bucket.tn += 1;
  }
  return bucket;
}

function metrics(bucket: Bucket): Record<string, number> {
  const tpr = bucket.tp / Math.max(1, bucket.tp + bucket.fn);
  const fpr = bucket.fp / Math.max(1, bucket.fp + bucket.tn);
  const precision = bucket.tp / Math.max(1, bucket.tp + bucket.fp);
  const recall = tpr;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    tpr: Number(tpr.toFixed(4)),
    fpr: Number(fpr.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

const overall = evaluate(test);
const unseen = test.filter((sample) => sample.source.includes("unseen"));
const unseenBucket = evaluate(unseen);

// Risk-score histogram (10 bins over the full test set).
const histogram = new Array<number>(10).fill(0);
for (const sample of test) {
  const probability = scoreFeatures(sample.features)?.probability ?? 0;
  const bin = Math.min(9, Math.floor(probability * 10));
  histogram[bin] = (histogram[bin] ?? 0) + 1;
}

const started = performance.now();
for (let index = 0; index < 200; index += 1) {
  scoreFeatures(test[index % test.length]?.features ?? []);
}
const elapsedMs = performance.now() - started;
const perInferenceMs = elapsedMs / 200;

console.log(JSON.stringify({
  thresholds,
  overall: { counts: overall, ...metrics(overall) },
  unseenVariants: {
    n: unseen.length,
    counts: unseenBucket,
    ...metrics(unseenBucket),
  },
  scoreHistogram: histogram,
  inference: {
    meanMs: Number(perInferenceMs.toFixed(3)),
    samples: 200,
  },
}, null, 2));
