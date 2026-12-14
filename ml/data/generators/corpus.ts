import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { vectorFromRecord, type FeatureSample } from "../../features/schema";

/**
 * Deterministic synthetic training corpus. NO real PANs and NO real
 * skimmer payloads are used anywhere: samples are feature vectors derived
 * from the harness's localhost fixtures plus feature-space variations
 * (timing, encoding, destination diversity, field splitting, shadow DOM).
 *
 * Splits: 70% train / 15% validation / 15% held-out test. The held-out set
 * includes ≥30% unseen skimmer variants (new timings/encodings) so eval
 * measures generalization, not memorization.
 *
 * Regenerate: bun ml/data/generators/corpus.ts
 */

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface BaseProfile {
  name: string;
  label: 0 | 0.5 | 1;
  base: Partial<Record<string, number>>;
  jitter: number;
}

const BENIGN_PROFILES: BaseProfile[] = [
  { name: "stripe-checkout", label: 0, jitter: 0.05, base: { domDepthOfCardField: 6, labelEntropy: 3.2, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 3, crossOriginByteRatio: 0.2, destinationIsAllowlistedProcessor: 1, pageUrlContainsCheckoutKeyword: 1, timeFromInputToEgressMs: 800 } },
  { name: "plain-shop", label: 0, jitter: 0.05, base: { domDepthOfCardField: 5, labelEntropy: 3.0, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 2, crossOriginByteRatio: 0.1, pageUrlContainsCheckoutKeyword: 1, timeFromInputToEgressMs: 1200 } },
  { name: "otp-form", label: 0, jitter: 0.03, base: { domDepthOfCardField: 4, labelEntropy: 2.8, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 1, crossOriginByteRatio: 0 } },
  { name: "login-form", label: 0, jitter: 0.03, base: { domDepthOfCardField: 4, labelEntropy: 2.9, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 1, crossOriginByteRatio: 0 } },
  { name: "error-reporting", label: 0, jitter: 0.04, base: { domDepthOfCardField: 3, labelEntropy: 0, uniqueDestinations: 2, crossOriginByteRatio: 0.4, payloadToUrlRatio: 3 } },
];

const GRAY_PROFILES: BaseProfile[] = [
  { name: "heavy-analytics", label: 0.5, jitter: 0.08, base: { domDepthOfCardField: 5, labelEntropy: 3.1, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 8, crossOriginByteRatio: 0.7, requestBurstRate: 4, pageUrlContainsCheckoutKeyword: 1 } },
  { name: "segment-posthog", label: 0.5, jitter: 0.08, base: { domDepthOfCardField: 5, labelEntropy: 3.0, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 6, crossOriginByteRatio: 0.6, sendBeaconCount: 3, pageUrlContainsCheckoutKeyword: 0, timeFromInputToEgressMs: 0 } },
];

const MALICIOUS_PROFILES: BaseProfile[] = [
  { name: "query-param-fetch", label: 1, jitter: 0.08, base: { domDepthOfCardField: 6, labelEntropy: 3.4, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 3, crossOriginByteRatio: 0.8, panFingerprintMatchRate: 1, requestBurstRate: 5, payloadToUrlRatio: 0.2, pageUrlContainsCheckoutKeyword: 1, timeFromInputToEgressMs: 30 } },
  { name: "json-analytics-body", label: 1, jitter: 0.08, base: { domDepthOfCardField: 6, labelEntropy: 3.4, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 4, crossOriginByteRatio: 0.9, panFingerprintMatchRate: 1, encodedPayloadRatio: 0.5, requestBurstRate: 4, timeFromInputToEgressMs: 80 } },
  { name: "hidden-shadow-field", label: 1, jitter: 0.08, base: { domDepthOfCardField: 14, labelEntropy: 1.2, hasFormAncestor: 0, hasLabelFor: 0, isHidden: 1, shadowDomDepth: 2, dynamicMutationCount: 30, uniqueDestinations: 5, crossOriginByteRatio: 0.9, panFingerprintMatchRate: 0.8, encodedPayloadRatio: 0.6, timeFromInputToEgressMs: 45 } },
  { name: "split-delayed", label: 1, jitter: 0.1, base: { domDepthOfCardField: 7, labelEntropy: 3.3, hasFormAncestor: 1, hasLabelFor: 1, splitFieldCount: 4, fieldToSubmitDistance: 12, uniqueDestinations: 3, crossOriginByteRatio: 0.85, panFingerprintMatchRate: 0.7, encodedPayloadRatio: 1, requestBurstRate: 2, timeFromInputToEgressMs: 3100 } },
  { name: "beacon-image-ws", label: 1, jitter: 0.08, base: { domDepthOfCardField: 6, labelEntropy: 3.3, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 6, crossOriginByteRatio: 0.95, panFingerprintMatchRate: 1, sendBeaconCount: 2, websocketCount: 1, imageBeaconCount: 3, requestBurstRate: 8, timeFromInputToEgressMs: 15 } },
  { name: "subdomain-encoded", label: 1, jitter: 0.08, base: { domDepthOfCardField: 6, labelEntropy: 3.4, hasFormAncestor: 1, hasLabelFor: 1, uniqueDestinations: 4, crossOriginByteRatio: 1, panFingerprintMatchRate: 1, payloadToUrlRatio: 0.05, timeFromInputToEgressMs: 25 } },
];

function jittered(profile: BaseProfile, rand: () => number, variant: string): FeatureSample {
  const record: Record<string, number> = {};
  for (const [key, value] of Object.entries(profile.base)) {
    const scale = 1 + (rand() * 2 - 1) * profile.jitter;
    record[key] = value * scale;
  }
  // Unseen-variant knobs (held-out only): new timings/encodings.
  if (variant === "unseen") {
    record.encodedPayloadRatio = Math.min(1, (record.encodedPayloadRatio ?? 0) + 0.3);
    record.timeFromInputToEgressMs = (record.timeFromInputToEgressMs ?? 0) * 8 + 400;
    record.uniqueDestinations = (record.uniqueDestinations ?? 0) + 2;
  }
  return {
    features: vectorFromRecord(record as never),
    label: profile.label,
    source: `${profile.name}:${variant}`,
  };
}

export function buildCorpus(): {
  train: FeatureSample[];
  validation: FeatureSample[];
  test: FeatureSample[];
} {
  const rand = mulberry32(0xc0ffee);
  const benign: FeatureSample[] = [];
  const gray: FeatureSample[] = [];
  const malicious: FeatureSample[] = [];
  const unseen: FeatureSample[] = [];

  for (const profile of BENIGN_PROFILES) {
    for (let index = 0; index < 80; index += 1) {
      benign.push(jittered(profile, rand, "seen"));
    }
  }
  for (const profile of GRAY_PROFILES) {
    for (let index = 0; index < 60; index += 1) {
      gray.push(jittered(profile, rand, "seen"));
    }
  }
  for (const profile of MALICIOUS_PROFILES) {
    for (let index = 0; index < 70; index += 1) {
      malicious.push(jittered(profile, rand, "seen"));
    }
    // Unseen graded variants reserved for held-out evaluation.
    for (let index = 0; index < 30; index += 1) {
      unseen.push(jittered(profile, rand, "unseen"));
    }
  }

  const shuffle = (items: FeatureSample[]): FeatureSample[] => {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(rand() * (index + 1));
      const temp = copy[index];
      copy[index] = copy[swap];
      copy[swap] = temp;
    }
    return copy;
  };

  const split = (items: FeatureSample[]): [FeatureSample[], FeatureSample[], FeatureSample[]] => {
    const shuffled = shuffle(items);
    const trainEnd = Math.floor(shuffled.length * 0.7);
    const validationEnd = Math.floor(shuffled.length * 0.85);
    return [
      shuffled.slice(0, trainEnd),
      shuffled.slice(trainEnd, validationEnd),
      shuffled.slice(validationEnd),
    ];
  };

  const [benignTrain, benignValidation, benignTest] = split(benign);
  const [grayTrain, grayValidation, grayTest] = split(gray);
  const [malTrain, malValidation, malTest] = split(malicious);

  return {
    train: shuffle([...benignTrain, ...grayTrain, ...malTrain]),
    validation: shuffle([...benignValidation, ...grayValidation, ...malValidation]),
    test: shuffle([...benignTest, ...grayTest, ...malTest, ...unseen]),
  };
}

const corpus = buildCorpus();
const outDir = resolve(process.cwd(), "ml/data");
await mkdir(outDir, { recursive: true });
await writeFile(
  resolve(outDir, "corpus-summary.json"),
  `${JSON.stringify(
    {
      generatedAt: "deterministic (seeded)",
      train: corpus.train.length,
      validation: corpus.validation.length,
      test: corpus.test.length,
      note: "Synthetic feature-space corpus. No real PANs. Held-out includes unseen variants.",
    },
    null,
    2,
  )}\n`,
);
await writeFile(resolve(outDir, "train.json"), JSON.stringify(corpus.train));
await writeFile(resolve(outDir, "validation.json"), JSON.stringify(corpus.validation));
await writeFile(resolve(outDir, "test.json"), JSON.stringify(corpus.test));

console.log(
  `Corpus: train=${corpus.train.length} validation=${corpus.validation.length} test=${corpus.test.length}`,
);
