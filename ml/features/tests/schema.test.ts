import { describe, expect, it } from "vitest";
import {
  FEATURE_NAMES,
  blankVector,
  shannonEntropy,
  validateVector,
  vectorFromRecord,
} from "../schema";
import {
  buildFeatureVector,
  createSession,
  type NetworkObservation,
} from "../extractor";
import { isMlAvailable, loadModel, scoreFeatures, unloadModel } from "../../inference/scorer";

describe("feature schema", () => {
  it("has a fixed ordered feature list", () => {
    expect(FEATURE_NAMES.length).toBe(23);
    expect(new Set(FEATURE_NAMES).size).toBe(23);
  });

  it("blank vector validates; wrong lengths do not", () => {
    expect(validateVector(blankVector())).toBe(true);
    expect(validateVector([1, 2, 3])).toBe(false);
    expect(validateVector([...blankVector(), Number.NaN])).toBe(false);
  });

  it("vectorFromRecord defaults missing features to zero", () => {
    const vector = vectorFromRecord({ isHidden: 1 });
    expect(vector[FEATURE_NAMES.indexOf("isHidden")]).toBe(1);
    expect(vector[FEATURE_NAMES.indexOf("hasFormAncestor")]).toBe(0);
  });

  it("shannon entropy is zero for empty/constant strings and positive for varied text", () => {
    expect(shannonEntropy("")).toBe(0);
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("abcd")).toBeGreaterThan(0);
  });
});

describe("session extractor", () => {
  function event(overrides: Partial<NetworkObservation>): NetworkObservation {
    return {
      destination: "http://evil.localhost:8080/collect",
      bytesOut: 100,
      bytesIn: 0,
      payloadBytes: 50,
      urlBytes: 30,
      channel: "fetch",
      panFingerprint: false,
      encoded: false,
      ts: 1_000,
      ...overrides,
    };
  }

  it("aggregates destinations, fingerprint rate, and channel counts", () => {
    const session = createSession("http://shop.example/checkout");
    session.dom = {
      domDepthOfCardField: 6,
      labelEntropy: 3.2,
      hasFormAncestor: true,
      hasLabelFor: true,
      isHidden: false,
      isAbsolutelyPositioned: false,
      dynamicMutationCount: 2,
      shadowDomDepth: 0,
      fieldToSubmitDistance: 3,
      splitFieldCount: 0,
    };
    session.firstInputTs = 900;
    session.lastInputTs = 950;
    session.uniqueDestinations.add("evil.localhost");
    session.totalBytes = 100;
    session.crossOriginBytes = 100;
    session.events.push(event({ panFingerprint: true, ts: 1_000 }));

    const vector = buildFeatureVector(session);
    const at = (name: (typeof FEATURE_NAMES)[number]): number =>
      vector[FEATURE_NAMES.indexOf(name)] ?? -1;

    expect(at("uniqueDestinations")).toBe(1);
    expect(at("panFingerprintMatchRate")).toBe(1);
    expect(at("crossOriginByteRatio")).toBe(1);
    expect(at("pageUrlContainsCheckoutKeyword")).toBe(1);
    expect(at("timeFromInputToEgressMs")).toBe(50);
    expect(validateVector(vector)).toBe(true);
  });
});

describe("scorer lifecycle", () => {
  it("rejects malformed artifacts and reports unavailable", () => {
    unloadModel();
    expect(isMlAvailable()).toBe(false);
    expect(loadModel({ featureNames: ["x"], treeJson: "{}" })).toBe(false);
    expect(scoreFeatures(blankVector())).toBeNull();
  });
});
