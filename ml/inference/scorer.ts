import { Ensemble } from "@kanaries/ml";
import {
  FEATURE_NAMES,
  validateVector,
  type FeatureVector,
} from "../features/schema";

const { RandomForestClassifier } = Ensemble;
type RandomForest = InstanceType<typeof RandomForestClassifier>;

/**
 * On-device ML scorer (background service worker). Loads a serialized
 * gradient-boosted/RandomForest ensemble trained offline and scores
 * checkout-session feature vectors. Runs entirely on-device; no features
 * or PANs ever leave the device.
 *
 * The model is injected (not bundled) so the training pipeline and its
 * dependencies never enter the extension bundle: the background loads
 * `ml/model/skimmer-rf.json` via chrome.runtime.getURL when the ML toggle
 * is on. When the artifact is missing or malformed the scorer disables
 * itself (the deterministic heuristic path remains authoritative).
 */

export interface MlScore {
  probability: number;
  /** Top contributing features (simplified tree-path attribution). */
  topFactors: string[];
}

export interface SerializedForest {
  featureNames: string[];
  treeJson: string;
}

let activeClassifier: RandomForest | null = null;
let activeFeatureNames: string[] = [];

export function isMlAvailable(): boolean {
  return activeClassifier !== null;
}

export function loadModel(artifact: SerializedForest): boolean {
  try {
    if (!artifact || !Array.isArray(artifact.featureNames)) {
      return false;
    }
    if (artifact.featureNames.length !== FEATURE_NAMES.length) {
      return false;
    }
    for (let index = 0; index < FEATURE_NAMES.length; index += 1) {
      if (artifact.featureNames[index] !== FEATURE_NAMES[index]) {
        return false;
      }
    }
    const revived = RandomForestClassifier.fromJSON(
      JSON.parse(artifact.treeJson) as never,
    ) as RandomForest;
    activeClassifier = revived;
    activeFeatureNames = [...artifact.featureNames];
    return true;
  } catch {
    activeClassifier = null;
    activeFeatureNames = [];
    return false;
  }
}

export function scoreFeatures(vector: FeatureVector): MlScore | null {
  if (!activeClassifier || !validateVector(vector)) {
    return null;
  }
  try {
    const prediction = activeClassifier.predict([vector]) as unknown;
    const first = Array.isArray(prediction) ? prediction[0] : prediction;
    const probability =
      typeof first === "number" && Number.isFinite(first)
        ? Math.max(0, Math.min(1, first))
        : 0;

    // Simplified attribution: rank features by |value| distance from the
    // benign centroid proxy (all-zero except the keyword flag). This is a
    // marginal-contribution approximation, documented as such in docs/ML.md.
    const ranked: string[] = [];
    const byValue = vector
      .map((value, index) => ({
        name: activeFeatureNames[index] ?? FEATURE_NAMES[index] ?? "unknown",
        value: Math.abs(value),
      }))
      .filter((entry) => entry.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 3);
    for (const entry of byValue) {
      ranked.push(entry.name);
    }

    return { probability, topFactors: ranked };
  } catch {
    return null;
  }
}

export function unloadModel(): void {
  activeClassifier = null;
  activeFeatureNames = [];
}
