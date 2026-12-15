import {
  observeCardFields,
  getPageReputationSignalsForCurrentDocument,
  type CardFieldSnapshot,
} from "./detection";
import { isCardFieldElement } from "../shared/card-input";
import {
  isKnownProcessorOrigin,
  registrableDomain,
  type Signal,
  type SignalScore,
} from "../core";
import {
  createInlineBadge,
  type InlineBadgeController,
} from "../ui/inline-badge";

declare const __CARDGUARD_TEST__: boolean;

/**
 * Test-only DOM events. In release builds every `cardguard:*` dispatch is
 * dead code (the build-time flag is false and Rollup eliminates it), so
 * page scripts can never observe or influence extension telemetry. E2E
 * suites read state through the extension (storage.session) instead.
 */
function dispatchTestEvent(name: string, detail?: unknown): void {
  if (!__CARDGUARD_TEST__) {
    return;
  }
  document.dispatchEvent(new CustomEvent(name, detail === undefined ? undefined : { detail }));
}

interface HookReport {
  destinationOrigin: string;
  channel: "fetch" | "xhr" | "beacon" | "websocket" | "image";
  typedMatch: boolean;
  cardLike: boolean;
  scriptAssignedMatch: boolean;
  lastActivity: "blur" | "submit" | "click" | "pagehide" | null;
  elapsedMs: number | null;
}

const hookChannels = new Set(["fetch", "xhr", "beacon", "websocket", "image"]);
const hookActivities = new Set(["blur", "submit", "click", "pagehide"]);
const signals = new Set<string>([
  "top-level-card-field",
  "untrusted-iframe-origin",
  "cross-origin-form-action",
  "insecure-form-action",
  "hidden-card-field",
  "overlaid-card-field",
  "cross-origin-card-payload",
  "same-domain-card-payload",
  "typed-card-egress",
  "domain-age-under-30-days",
  "domain-age-under-90-days",
  "lookalike-domain",
  "brand-domain-mismatch",
  "blocklisted-domain",
  "safe-browsing-match",
  "denylisted-domain",
  "dns-anomaly",
  "missing-support-links",
  "urgency-text",
]);

function isHookChannel(value: unknown): value is HookReport["channel"] {
  return typeof value === "string" && hookChannels.has(value);
}

function isHookActivity(value: unknown): value is HookReport["lastActivity"] {
  return (
    value === null || (typeof value === "string" && hookActivities.has(value))
  );
}

function isSignal(value: unknown): value is Signal {
  return typeof value === "string" && signals.has(value);
}

function isSignalLevel(value: unknown): value is SignalScore["level"] {
  return value === "ok" || value === "warn" || value === "danger";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOrigin(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.origin === value &&
      ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)
    );
  } catch {
    return false;
  }
}

function validateHookReport(value: unknown): HookReport | null {
  if (!isRecord(value)) {
    return null;
  }
  const {
    destinationOrigin,
    channel,
    typedMatch,
    cardLike,
    scriptAssignedMatch,
  } = value;
  const { lastActivity, elapsedMs } = value;

  if (
    !isOrigin(destinationOrigin) ||
    !isHookChannel(channel) ||
    typeof typedMatch !== "boolean" ||
    typeof cardLike !== "boolean" ||
    typeof scriptAssignedMatch !== "boolean" ||
    !isHookActivity(lastActivity) ||
    !(
      elapsedMs === null ||
      (typeof elapsedMs === "number" &&
        Number.isFinite(elapsedMs) &&
        elapsedMs >= 0)
    ) ||
    (!typedMatch && !cardLike && !scriptAssignedMatch)
  ) {
    return null;
  }

  return {
    destinationOrigin,
    channel,
    typedMatch,
    cardLike,
    scriptAssignedMatch,
    lastActivity,
    elapsedMs,
  };
}

type MessageKind = "dom" | "network";

interface FieldMeta {
  frame: "top-level" | "iframe";
  iframeOrigin: string | null;
  hidden: boolean;
  zeroSize: boolean;
  offscreen: boolean;
  overlaid: boolean;
  signals: string[];
}

function sendSignals(
  signalList: readonly Signal[],
  kind: MessageKind,
  hasCardField = false,
  destination?: string,
  fields?: FieldMeta[],
  activity?: { lastActivity: HookReport["lastActivity"]; elapsedMs: number | null; channel: HookReport["channel"] },
  scanDurationMs?: number,
): void {
  // DOM snapshots are always sent, even when empty: an empty snapshot is how
  // the background learns a frame's card fields were removed (or corrected),
  // replacing its previous snapshot instead of leaving stale signals active.
  if (kind === "network" && signalList.length === 0 && !hasCardField) {
    return;
  }
  try {
    chrome.runtime.sendMessage(
      {
        type: "CARDGUARD_SIGNALS",
        kind,
        signals: [...new Set(signalList)],
        hasCardField,
        ...(destination === undefined ? {} : { destination }),
        ...(fields === undefined ? {} : { fields }),
        ...(activity === undefined ? {} : { activity }),
        ...(scanDurationMs === undefined ? {} : { scanDurationMs }),
      },
      () => {
        if (chrome.runtime.lastError) {
          dispatchTestEvent("cardguard:background-error");
        }
      },
    );
  } catch {
    dispatchTestEvent("cardguard:background-error");
  }
}

/** Trusted submit/click → first-party fetch/XHR window. */
const FIRST_PARTY_ACTIVATION_MS = 2_000;

function handleHookReport(event: Event): void {
  const report = validateHookReport((event as CustomEvent<unknown>).detail);
  if (!report) {
    return;
  }

  dispatchTestEvent("cardguard:outgoing-hint", report);

  if (isKnownProcessorOrigin(report.destinationOrigin)) {
    return;
  }

  const activity = {
    lastActivity: report.lastActivity,
    elapsedMs: report.elapsedMs,
    channel: report.channel,
  };

  let destinationHost: string;
  try {
    destinationHost = new URL(report.destinationOrigin).hostname;
  } catch {
    return;
  }
  const destinationRegistrable = registrableDomain(destinationHost);
  const pageRegistrable = registrableDomain(location.hostname);
  const sameOrigin = report.destinationOrigin === location.origin;
  const sameRegistrable =
    destinationRegistrable !== null &&
    pageRegistrable !== null &&
    destinationRegistrable === pageRegistrable;
  const firstPartyDestination = sameOrigin || sameRegistrable;

  const isFirstPartyChannel = report.channel === "fetch" || report.channel === "xhr";
  const isSubmitOrClick =
    report.lastActivity === "submit" || report.lastActivity === "click";
  const withinActivationWindow =
    report.elapsedMs !== null && report.elapsedMs <= FIRST_PARTY_ACTIVATION_MS;

  // Legit first-party checkout: typed digits posted by fetch/XHR to the
  // page's own origin (or an api subdomain) within 2s of a trusted submit or
  // click. No warning. Skimmer channels (beacon/image/websocket), blur-triggered
  // sends, and stale/delayed sends stay high even on a first-party host.
  const firstPartyCheckout =
    report.typedMatch &&
    firstPartyDestination &&
    isFirstPartyChannel &&
    isSubmitOrClick &&
    withinActivationWindow;

  if (firstPartyCheckout) {
    return;
  }

  // Same-registrable generic (non-typed) payloads are first-party-ish: lower
  // weight, not exempt — compromised first-party endpoints exist.
  if (firstPartyDestination && !report.typedMatch) {
    if (report.cardLike || report.scriptAssignedMatch) {
      sendSignals(
        ["same-domain-card-payload"],
        "network",
        false,
        report.destinationOrigin,
        undefined,
        activity,
      );
    }
    return;
  }

  if (report.typedMatch) {
    sendSignals(["typed-card-egress"], "network", false, report.destinationOrigin, undefined, activity);
  } else if (report.cardLike || report.scriptAssignedMatch) {
    sendSignals(
      ["cross-origin-card-payload"],
      "network",
      false,
      report.destinationOrigin,
      undefined,
      activity,
    );
  }
}

let latestAssessment: SignalScore = {
  score: 0,
  level: "ok",
  reasons: [],
};
let workerAssessment: SignalScore | null = null;
let inlineBadge: InlineBadgeController | null = null;
let latestSnapshot: CardFieldSnapshot | null = null;

// The isolated content script owns the report event name: generate it, bind
// the report listener once, and deliver the name to the MAIN-world hook via a
// single init event. The hook buffers early reports until init arrives. The
// old ping/re-announce oracle is removed: a page dispatching ping/ready gets
// no secret name and no response.
function createReportEventName(): string {
  const bytes = new Uint8Array(16);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return `cardguard-report-${Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")}`;
}

const reportEventName = createReportEventName();
document.addEventListener(reportEventName, handleHookReport);
document.dispatchEvent(
  new CustomEvent("cardguard-hook-init", { detail: reportEventName }),
);

// Best-effort notice that this frame is going away so the background can drop
// its DOM snapshot; a same-document unload inside an iframe does not produce a
// webNavigation event for the frame.
window.addEventListener(
  "pagehide",
  () => {
    try {
      chrome.runtime.sendMessage({ type: "CARDGUARD_FRAME_DETACHED" }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      return;
    }
  },
  true,
);

observeCardFields((snapshot) => {
  latestSnapshot = snapshot;
  latestAssessment = workerAssessment ?? snapshot.assessment;
  inlineBadge?.update(latestAssessment);
  dispatchTestEvent("cardguard:scan", snapshot);
  sendSignals(
    snapshot.signals,
    "dom",
    snapshot.hasCardField,
    undefined,
    snapshot.fields.map((field) => ({
      frame: field.frame,
      iframeOrigin: field.iframeOrigin,
      hidden: field.hidden,
      zeroSize: field.zeroSize,
      offscreen: field.offscreen,
      overlaid: field.overlaid,
      signals: field.signals,
    })),
    undefined,
    snapshot.scanDurationMs,
  );
});

document.addEventListener("focusin", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && isCardFieldElement(target)) {
    inlineBadge ??= createInlineBadge(latestAssessment);
    inlineBadge.update(latestAssessment);
    inlineBadge.showNear(target);
    return;
  }
  if (!inlineBadge?.containsEvent(event)) {
    inlineBadge?.hide();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (
    isRecord(message) &&
    message.type === "CARDGUARD_REPUTATION_CONTEXT" &&
    latestSnapshot
  ) {
    sendSignals(
      [
        ...latestSnapshot.signals,
        ...getPageReputationSignalsForCurrentDocument(),
      ],
      "dom",
      true,
    );
    return;
  }
  if (isRecord(message) && message.type === "CARDGUARD_RECHECK") {
    if (latestSnapshot) {
      sendSignals(
        latestSnapshot.signals,
        "dom",
        latestSnapshot.hasCardField,
        undefined,
        latestSnapshot.fields.map((field) => ({
          frame: field.frame,
          iframeOrigin: field.iframeOrigin,
          hidden: field.hidden,
          zeroSize: field.zeroSize,
          offscreen: field.offscreen,
          overlaid: field.overlaid,
          signals: field.signals,
        })),
      );
    }
    return;
  }
  if (
    isRecord(message) &&
    message.type === "CARDGUARD_SCORE_UPDATE" &&
    isRecord(message.score)
  ) {
    const score = message.score;
    const level = score.level;
    const reasons = score.reasons;
    if (
      typeof score.score === "number" &&
      Number.isFinite(score.score) &&
      isSignalLevel(level) &&
      Array.isArray(reasons) &&
      reasons.every(isSignal)
    ) {
      workerAssessment = {
        score: score.score,
        level,
        reasons: reasons.filter(isSignal),
      };
      latestAssessment = workerAssessment;
      inlineBadge?.update(latestAssessment);
      dispatchTestEvent("cardguard:score-update", latestAssessment satisfies SignalScore);
    }
  }
});
