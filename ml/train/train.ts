import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Ensemble } from "@kanaries/ml";
const { RandomForestClassifier } = Ensemble;
import { FEATURE_NAMES, type FeatureSample } from "../features/schema";

/**
 * Deterministic training (seeded corpus, fixed hyperparameters). Trains a
 * RandomForestClassifier on gray+a benign=0 / malicious=1 samples (gray
 * label 0.5 is mapped to 0 for binary training: "noisy but harmless" is
 * not an alert class). Serializes via the library's built-in toJSON.
 *
 * Run: bun ml/train/train.ts   (npm run ml:train)
 */

const dataDir = resolve(process.cwd(), "ml/data");
const modelDir = resolve(process.cwd(), "ml/model");

async function loadSplit(name: string): Promise<FeatureSample[]> {
  const raw = await readFile(resolve(dataDir, `${name}.json`), "utf8");
  return JSON.parse(raw) as FeatureSample[];
}

const train = await loadSplit("train");
const X = train.map((sample) => sample.features);
const y = train.map((sample) => (sample.label === 1 ? 1 : 0));

const classifier = new RandomForestClassifier({
  nEstimators: 60,
  maxDepth: 8,
} as never);
classifier.fit(X, y);

const serialized = classifier.toJSON();
await mkdir(modelDir, { recursive: true });
await writeFile(
  resolve(modelDir, "skimmer-rf.json"),
  `${JSON.stringify({ featureNames: FEATURE_NAMES, treeJson: JSON.stringify(serialized) }, null, 1)}\n`,
);

const sizeBytes = JSON.stringify(serialized).length;
console.log(`Model serialized: ${sizeBytes} bytes (budget < 1_000_000)`);
if (sizeBytes > 1_000_000) {
  console.error("Model exceeds the 1 MB budget — reduce depth/estimators and retrain.");
  process.exit(1);
}
