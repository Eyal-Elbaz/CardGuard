/**
 * ML feature schema — the single source of truth shared by the extractor,
 * the trainer, and the tests. Every feature is computable from data the
 * extension already observes (content-script DOM scans, MAIN-world hook
 * reports, webRequest events). Nothing requires page-visible
 * instrumentation.
 *
 * Feature order is fixed; the serialized model embeds feature names and
 * inference validates length against this list.
 */

export const FEATURE_NAMES = [
  // DOM / structural (content script, per frame scan)
  "domDepthOfCardField",
  "labelEntropy",
  "hasFormAncestor",
  "hasLabelFor",
  "isHidden",
  "isAbsolutelyPositioned",
  "dynamicMutationCount",
  "shadowDomDepth",
  "fieldToSubmitDistance",
  "splitFieldCount",
  // Network / behavioral (per checkout session, background-aggregated)
  "uniqueDestinations",
  "crossOriginByteRatio",
  "payloadToUrlRatio",
  "requestBurstRate",
  "panFingerprintMatchRate",
  "encodedPayloadRatio",
  "sendBeaconCount",
  "websocketCount",
  "imageBeaconCount",
  "timeFromInputToEgressMs",
  // Context / provenance
  "destinationIsAllowlistedProcessor",
  "pageUrlContainsCheckoutKeyword",
  "hasServiceWorkerController",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

export type FeatureVector = number[];

export interface FeatureSample {
  features: FeatureVector;
  label: 0 | 0.5 | 1;
  source: string;
}

export function blankVector(): FeatureVector {
  return FEATURE_NAMES.map(() => 0);
}

export function vectorFromRecord(record: Partial<Record<FeatureName, number>>): FeatureVector {
  return FEATURE_NAMES.map((name) => {
    const value = record[name];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  });
}

export function validateVector(vector: readonly number[]): boolean {
  return (
    Array.isArray(vector) &&
    vector.length === FEATURE_NAMES.length &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value))
  );
}

/** Shannon entropy (bits/char) over a string; 0 for empty input. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) {
    return 0;
  }
  const frequencies = new Map<string, number>();
  for (const character of value) {
    frequencies.set(character, (frequencies.get(character) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of frequencies.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
