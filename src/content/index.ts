import { observeCardFields } from "./detection";
import { isKnownProcessorOrigin, type Signal, type SignalScore } from "../core";

interface HookReport {
  destinationOrigin: string;
  channel: "fetch" | "xhr" | "beacon" | "websocket" | "image";
  typedMatch: boolean;
  cardLike: boolean;
  scriptAssignedMatch: boolean;
  lastActivity: "blur" | "submit" | "pagehide" | null;
  elapsedMs: number | null;
}

const hookChannels = new Set(["fetch", "xhr", "beacon", "websocket", "image"]);
const hookActivities = new Set(["blur", "submit", "pagehide"]);
const signals = new Set<string>([
  "top-level-card-field",
  "untrusted-iframe-origin",
  "cross-origin-form-action",
  "insecure-form-action",
  "hidden-card-field",
  "overlaid-card-field",
  "cross-origin-card-payload",
  "typed-card-egress",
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

function sendSignals(signalList: readonly Signal[]): void {
  if (signalList.length === 0) {
    return;
  }
  try {
    chrome.runtime.sendMessage(
      { type: "CARDGUARD_SIGNALS", signals: [...new Set(signalList)] },
      () => {
        if (chrome.runtime.lastError) {
          document.dispatchEvent(new CustomEvent("cardguard:background-error"));
        }
      },
    );
  } catch {
    document.dispatchEvent(new CustomEvent("cardguard:background-error"));
  }
}

function handleHookReport(event: Event): void {
  const report = validateHookReport((event as CustomEvent<unknown>).detail);
  if (!report) {
    return;
  }

  document.dispatchEvent(
    new CustomEvent("cardguard:outgoing-hint", {
      detail: report,
    }),
  );

  if (
    report.destinationOrigin === location.origin ||
    isKnownProcessorOrigin(report.destinationOrigin)
  ) {
    return;
  }

  if (report.typedMatch) {
    sendSignals(["typed-card-egress"]);
  } else if (report.cardLike || report.scriptAssignedMatch) {
    sendSignals(["cross-origin-card-payload"]);
  }
}

document.addEventListener("cardguard-hook-ready", (event) => {
  const eventName = (event as CustomEvent<unknown>).detail;
  if (
    typeof eventName === "string" &&
    /^cardguard-report-[a-f0-9]{32}$/.test(eventName)
  ) {
    document.addEventListener(eventName, handleHookReport);
  }
});

observeCardFields((snapshot) => {
  document.dispatchEvent(
    new CustomEvent("cardguard:scan", {
      detail: snapshot,
    }),
  );
  sendSignals(snapshot.signals);
});

chrome.runtime.onMessage.addListener((message) => {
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
      document.dispatchEvent(
        new CustomEvent("cardguard:score-update", {
          detail: {
            score: score.score,
            level,
            reasons: reasons.filter(isSignal),
          } satisfies SignalScore,
        }),
      );
    }
  }
});
