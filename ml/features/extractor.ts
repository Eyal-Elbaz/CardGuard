import {
  blankVector,
  vectorFromRecord,
  type FeatureVector,
} from "./schema";

/**
 * Session feature accumulation. The background feeds normalized observations
 * in (dom scan summaries, outbound channel events, PAN-fingerprint matches)
 * and the extractor emits a fixed feature vector per checkout session.
 * Features come only from extension-controlled observation: content-script
 * scans and webRequest/hook events. No page-visible instrumentation.
 */

export interface DomObservation {
  domDepthOfCardField: number;
  labelEntropy: number;
  hasFormAncestor: boolean;
  hasLabelFor: boolean;
  isHidden: boolean;
  isAbsolutelyPositioned: boolean;
  dynamicMutationCount: number;
  shadowDomDepth: number;
  fieldToSubmitDistance: number;
  splitFieldCount: number;
}

export interface NetworkObservation {
  destination: string;
  bytesOut: number;
  bytesIn: number;
  payloadBytes: number;
  urlBytes: number;
  channel: string;
  panFingerprint: boolean;
  encoded: boolean;
  ts: number;
}

export interface SessionState {
  dom: DomObservation | null;
  events: NetworkObservation[];
  firstInputTs: number | null;
  lastInputTs: number | null;
  uniqueDestinations: Set<string>;
  crossOriginBytes: number;
  totalBytes: number;
  allowlistedDestination: boolean;
  pageUrl: string;
  hasServiceWorkerController: boolean;
}

export function createSession(pageUrl = ""): SessionState {
  return {
    dom: null,
    events: [],
    firstInputTs: null,
    lastInputTs: null,
    uniqueDestinations: new Set(),
    crossOriginBytes: 0,
    totalBytes: 0,
    allowlistedDestination: false,
    pageUrl,
    hasServiceWorkerController: false,
  };
}

const checkoutKeyword = /checkout|payment|pay|billing|shop/i;

export function buildFeatureVector(session: SessionState): FeatureVector {
  const { dom, events } = session;
  const panEvents = events.filter((event) => event.panFingerprint);
  const lastInputTs = session.lastInputTs ?? session.firstInputTs ?? 0;
  const firstEgress = events.find((event) => event.panFingerprint)?.ts;
  const timeFromInputToEgressMs =
    firstEgress !== undefined && lastInputTs > 0
      ? Math.max(0, firstEgress - lastInputTs)
      : 0;

  const burstWindow = events.filter(
    (event) => lastInputTs > 0 && event.ts - lastInputTs < 1000,
  ).length;

  const totalPayload = events.reduce((sum, event) => sum + event.payloadBytes, 0);
  const totalUrl = events.reduce((sum, event) => sum + event.urlBytes, 0);

  return vectorFromRecord({
    domDepthOfCardField: dom?.domDepthOfCardField ?? 0,
    labelEntropy: dom?.labelEntropy ?? 0,
    hasFormAncestor: dom?.hasFormAncestor ? 1 : 0,
    hasLabelFor: dom?.hasLabelFor ? 1 : 0,
    isHidden: dom?.isHidden ? 1 : 0,
    isAbsolutelyPositioned: dom?.isAbsolutelyPositioned ? 1 : 0,
    dynamicMutationCount: dom?.dynamicMutationCount ?? 0,
    shadowDomDepth: dom?.shadowDomDepth ?? 0,
    fieldToSubmitDistance: dom?.fieldToSubmitDistance ?? 0,
    splitFieldCount: dom?.splitFieldCount ?? 0,
    uniqueDestinations: session.uniqueDestinations.size,
    crossOriginByteRatio:
      session.totalBytes > 0 ? session.crossOriginBytes / session.totalBytes : 0,
    payloadToUrlRatio: totalUrl > 0 ? totalPayload / totalUrl : 0,
    requestBurstRate: burstWindow,
    panFingerprintMatchRate:
      events.length > 0 ? panEvents.length / events.length : 0,
    encodedPayloadRatio:
      events.length > 0
        ? events.filter((event) => event.encoded).length / events.length
        : 0,
    sendBeaconCount: events.filter((event) => event.channel === "beacon").length,
    websocketCount: events.filter((event) => event.channel === "websocket").length,
    imageBeaconCount: events.filter((event) => event.channel === "image").length,
    timeFromInputToEgressMs,
    destinationIsAllowlistedProcessor: session.allowlistedDestination ? 1 : 0,
    pageUrlContainsCheckoutKeyword: checkoutKeyword.test(session.pageUrl) ? 1 : 0,
    hasServiceWorkerController: session.hasServiceWorkerController ? 1 : 0,
  });
}

export function blankSessionVector(): FeatureVector {
  return blankVector();
}
