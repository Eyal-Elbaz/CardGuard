import {
  extractCandidates,
  isKnownDomain,
  isKnownProcessorOrigin,
  looksLikeCardNumber,
  normalizeSettings,
  registrableDomain,
  scoreSignalsForSensitivity,
  type Signal,
  type SignalScore,
  type CardGuardSettings,
} from "../core";
import {
  applyDomSnapshot,
  applyNetworkObservation,
  applyReputation,
  clearFrame,
  emptyTabState,
  isValidTabState,
  tabStateSignals,
  visibleSignals,
  type TabState,
} from "./tab-state";
import {
  collectReputationSignals,
  type DomainAgeCache,
  type SafeBrowsingCache,
} from "./reputation";
import { emitTestFields, emitTestLog, type CardGuardTestEntry } from "./test-bridge";
import { checkDnsSanity } from "./dns-check";
import {
  buildFeatureVector,
  createSession,
  type NetworkObservation,
  type SessionState,
} from "../../ml/features/extractor";
import {
  isMlAvailable,
  loadModel,
  scoreFeatures,
} from "../../ml/inference/scorer";
import thresholdsData from "../../ml/model/thresholds.json";

/**
 * ML Stage-2 integration. The deterministic Stage-1 heuristics remain the
 * fast path and authoritative safety net; ML only runs when enabled in
 * settings, only *adds* the advisory `ml-risk` signal, and can never lower
 * severity or override high-confidence evidence.
 */
const ML_PASSIVE_THRESHOLD =
  (thresholdsData as { passiveBelow?: number }).passiveBelow ?? 0.7;

const mlSessions = new Map<number, SessionState>();
let mlModelLoading: Promise<boolean> | null = null;

async function ensureMlModel(): Promise<boolean> {
  if (isMlAvailable()) {
    return true;
  }
  mlModelLoading ??= (async () => {
    try {
      const url = chrome.runtime.getURL("ml/model/skimmer-rf.json");
      const response = await fetch(url);
      if (!response.ok) {
        return false;
      }
      const artifact = (await response.json()) as {
        featureNames: string[];
        treeJson: string;
      };
      return loadModel(artifact);
    } catch {
      return false;
    }
  })();
  return mlModelLoading;
}

function recordNetworkEvent(
  tabId: number,
  event: NetworkObservation,
  pageUrl: string | undefined,
): void {
  let session = mlSessions.get(tabId);
  if (!session) {
    session = createSession(pageUrl ?? "");
    mlSessions.set(tabId, session);
  }
  session.events.push(event);
  try {
    const host = new URL(event.destination).hostname;
    session.uniqueDestinations.add(host);
  } catch {
    // Non-URL destinations contribute no domain features.
  }
  session.totalBytes += event.bytesOut + event.bytesIn;
  if (event.channel !== "same-origin") {
    session.crossOriginBytes += event.bytesOut;
  }
}

async function maybeApplyMlRisk(
  tabId: number,
  pageUrl: string | undefined,
  settings: CardGuardSettings,
  currentSignals: readonly Signal[],
): Promise<void> {
  if (!settings.mlScoringEnabled) {
    return;
  }
  // Stage-1 hard rules already fired strongly: ML adds nothing.
  if (
    currentSignals.includes("typed-card-egress") ||
    currentSignals.includes("blocklisted-domain") ||
    currentSignals.includes("safe-browsing-match") ||
    currentSignals.includes("denylisted-domain")
  ) {
    return;
  }
  const session = mlSessions.get(tabId);
  if (!session || session.events.length === 0) {
    return;
  }
  if (!(await ensureMlModel())) {
    return;
  }
  const score = scoreFeatures(buildFeatureVector(session));
  if (!score || score.probability < ML_PASSIVE_THRESHOLD) {
    return;
  }
  emitTestLog([
    {
      ruleId: "ml-risk",
      severity: "warn",
      channel: "ml",
      destination: canonicalOrigin(pageUrl ?? "") ?? null,
      redactedPan: null,
      ts: Date.now(),
    },
  ]);
  await queueTabOperation(tabId, async () => {
    const state = await readTabState(tabId);
    const next = applyNetworkObservation(state, ["ml-risk"]);
    await writeTabState(tabId, next, settings, pageUrl);
  });
}

function toTestEntries(
  score: SignalScore,
  channel: string,
  destination: string | null,
): CardGuardTestEntry[] {
  if (score.reasons.length === 0) {
    return [
      {
        ruleId: "no-signal",
        severity: "ok",
        channel,
        destination,
        redactedPan: null,
        ts: Date.now(),
      },
    ];
  }
  return score.reasons.map((ruleId) => ({
    ruleId,
    severity: score.level,
    channel,
    destination,
    redactedPan: null,
    ts: Date.now(),
  }));
}

interface ContentSignalMessage {
  type: "CARDGUARD_SIGNALS";
  kind: "dom" | "network";
  signals: unknown;
  hasCardField?: unknown;
  destination?: string;
  fields?: unknown;
  activity?: unknown;
  scanDurationMs?: unknown;
}

function isActivity(value: unknown): value is {
  lastActivity: "blur" | "submit" | "pagehide" | null;
  elapsedMs: number | null;
  channel: string;
} {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const activity = value as Record<string, unknown>;
  const activities = ["blur", "submit", "pagehide"];
  return (
    (activity.lastActivity === null ||
      (typeof activity.lastActivity === "string" && activities.includes(activity.lastActivity))) &&
    (activity.elapsedMs === null ||
      (typeof activity.elapsedMs === "number" && Number.isFinite(activity.elapsedMs) && activity.elapsedMs >= 0)) &&
    typeof activity.channel === "string"
  );
}

const FRAME_CONTEXTS = new Set(["top-level", "iframe"]);

function isFieldMeta(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const field = value as Record<string, unknown>;
  return (
    typeof field.frame === "string" &&
    FRAME_CONTEXTS.has(field.frame) &&
    (field.iframeOrigin === null || typeof field.iframeOrigin === "string") &&
    typeof field.hidden === "boolean" &&
    typeof field.zeroSize === "boolean" &&
    typeof field.offscreen === "boolean" &&
    typeof field.overlaid === "boolean" &&
    Array.isArray(field.signals) &&
    field.signals.every((signal) => typeof signal === "string")
  );
}

interface FrameDetachedMessage {
  type: "CARDGUARD_FRAME_DETACHED";
}

const settingsKey = "cardguard-settings";
const signalValues: readonly Signal[] = [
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
  "ml-risk",
  "missing-support-links",
  "urgency-text",
];
const signalSet = new Set<string>(signalValues);
const tabQueues = new Map<number, Promise<void>>();

/**
 * Upper bound on request-body bytes inspected per webRequest event. Larger
 * uploads are only searched within their first bytes; nothing is stored.
 */
const MAX_WEBREQUEST_BODY_BYTES = 65_536;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSignal(value: unknown): value is Signal {
  return typeof value === "string" && signalSet.has(value);
}

function isMessageKind(value: unknown): value is "dom" | "network" {
  return value === "dom" || value === "network";
}

function normalizeSignals(value: unknown): Signal[] {
  return Array.isArray(value) ? value.filter(isSignal) : [];
}

function sessionGet(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.get(key, (items) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("session-read-failed"));
        return;
      }
      resolve(items[key]);
    });
  });
}

function sessionSet(key: string, value: TabState): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.set({ [key]: value }, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("session-write-failed"));
        return;
      }
      resolve();
    });
  });
}

function sessionRemove(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.remove(key, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("session-remove-failed"));
        return;
      }
      resolve();
    });
  });
}

function withCallback(
  operation: (callback: () => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    operation(() => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("toolbar-update-failed"));
        return;
      }
      resolve();
    });
  });
}

function stateKey(tabId: number): string {
  return `tab:${tabId}`;
}

function localGet(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(key, (items) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("local-read-failed"));
        return;
      }
      resolve(items[key]);
    });
  });
}

function localSet(key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("local-write-failed"));
        return;
      }
      resolve();
    });
  });
}

async function getSettings(): Promise<CardGuardSettings> {
  return normalizeSettings(await localGet(settingsKey));
}

const domainAgeCache: DomainAgeCache = {
  async get(domain) {
    const value = await localGet(`rdap-age:${domain}`);
    if (
      !isRecord(value) ||
      typeof value.checkedAt !== "number" ||
      !(
        value.registrationDate === null ||
        typeof value.registrationDate === "string"
      )
    ) {
      return undefined;
    }
    return {
      checkedAt: value.checkedAt,
      registrationDate: value.registrationDate,
    };
  },
  async set(domain, value) {
    await localSet(`rdap-age:${domain}`, value);
  },
};
const safeBrowsingCache: SafeBrowsingCache = {
  async get(domain) {
    const value = await localGet(`webrisk:${domain}`);
    if (
      !isRecord(value) ||
      typeof value.checkedAt !== "number" ||
      typeof value.matched !== "boolean"
    ) {
      return undefined;
    }
    return { checkedAt: value.checkedAt, matched: value.matched };
  },
  async set(domain, value) {
    await localSet(`webrisk:${domain}`, value);
  },
};

function queueTabOperation<T>(
  tabId: number,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const current = previous.then(operation);
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  tabQueues.set(tabId, tail);
  void tail.then(() => {
    if (tabQueues.get(tabId) === tail) {
      tabQueues.delete(tabId);
    }
  });
  return current;
}

async function readTabState(tabId: number): Promise<TabState> {
  const stored = await sessionGet(stateKey(tabId));
  return isValidTabState(stored) ? stored : emptyTabState();
}

async function writeTabState(
  tabId: number,
  state: TabState,
  settings: CardGuardSettings,
  pageUrl: string | undefined,
): Promise<void> {
  const score = visibleScore(tabId, state, settings, pageUrl);
  if (tabStateSignals(state).length === 0) {
    await sessionRemove(stateKey(tabId));
  } else {
    await sessionSet(stateKey(tabId), state);
  }
  await setBadge(tabId, score);
  await pushScore(tabId, score);
  emitTestLog(toTestEntries(score, "aggregated", canonicalOrigin(pageUrl)));
}

/**
 * Settings act as a filter over stored evidence at scoring time, so toggling a
 * lookup or heuristic recalculates assessments without losing the underlying
 * observations.
 */
function visibleScore(
  tabId: number,
  state: TabState,
  settings: CardGuardSettings,
  pageUrl: string | undefined,
): SignalScore {
  const domain = getRegistrableDomain(pageUrl);
  if (domain && settings.allowlist.includes(domain)) {
    return { score: 0, level: "ok", reasons: [] };
  }
  return scoreSignalsForSensitivity(
    visibleSignals(state, settings, domain),
    settings.sensitivity,
  );
}

function setBadge(tabId: number, score: SignalScore): Promise<void> {
  const color =
    score.level === "danger"
      ? "#c62828"
      : score.level === "warn"
        ? "#f9a825"
        : "#2e7d32";
  const text = score.score === 0 ? "0" : String(score.score).slice(0, 3);

  return withCallback((callback) =>
    chrome.action.setBadgeBackgroundColor({ tabId, color }, callback),
  ).then(() =>
    withCallback((callback) =>
      chrome.action.setBadgeText({ tabId, text }, callback),
    ),
  );
}

function pushScore(tabId: number, score: SignalScore): Promise<void> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(
      tabId,
      { type: "CARDGUARD_SCORE_UPDATE", score },
      () => {
        void chrome.runtime.lastError;
        resolve();
      },
    );
  });
}

async function clearTab(tabId: number): Promise<void> {
  await queueTabOperation(tabId, async () => {
    await sessionRemove(stateKey(tabId));
    const score: SignalScore = { score: 0, level: "ok", reasons: [] };
    await setBadge(tabId, score);
    await pushScore(tabId, score);
    emitTestLog(toTestEntries(score, "state", null));
  });
}

function errorBadge(tabId: number): void {
  void Promise.all([
    withCallback((callback) =>
      chrome.action.setBadgeBackgroundColor(
        { tabId, color: "#c62828" },
        callback,
      ),
    ),
    withCallback((callback) =>
      chrome.action.setBadgeText({ tabId, text: "!" }, callback),
    ),
  ]).catch(() => undefined);
}

function canonicalOrigin(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(value);
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function requestHasCardLikePayload(
  body: chrome.webRequest.OnBeforeRequestDetails["requestBody"],
): boolean {
  if (!body) {
    return false;
  }

  const inspect = (payload: string): boolean =>
    extractCandidates(payload.slice(0, MAX_WEBREQUEST_BODY_BYTES)).some(
      looksLikeCardNumber,
    );

  for (const values of Object.values(body.formData ?? {})) {
    const entries = Array.isArray(values) ? values : [values];
    if (entries.some((value) => typeof value === "string" && inspect(value))) {
      return true;
    }
  }

  for (const entry of body.raw ?? []) {
    if (entry.bytes) {
      const decoded = new TextDecoder().decode(
        entry.bytes.slice(0, MAX_WEBREQUEST_BODY_BYTES),
      );
      if (inspect(decoded)) {
        return true;
      }
    }
  }

  return false;
}

function getRegistrableDomain(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  try {
    return registrableDomain(new URL(value).hostname);
  } catch {
    return null;
  }
}

function refreshStoredTab(
  tabId: number,
  pageUrl: string | undefined,
  settings: CardGuardSettings,
): Promise<void> {
  return queueTabOperation(tabId, async () => {
    const stored = await sessionGet(stateKey(tabId));
    if (!isValidTabState(stored)) {
      return;
    }
    await writeTabState(tabId, stored, settings, pageUrl);
  });
}

async function refreshOpenTabs(): Promise<void> {
  const settings = await getSettings();
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      const tabId = tab.id;
      if (typeof tabId !== "number") {
        return;
      }
      await refreshStoredTab(tabId, tab.url, settings);
      try {
        chrome.tabs.sendMessage(tabId, { type: "CARDGUARD_RECHECK" }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        return;
      }
    }),
  );
}

async function updateFromContent(
  tabId: number,
  frameId: number,
  pageUrl: string | undefined,
  kind: "dom" | "network",
  signals: readonly Signal[],
  hasCardField: boolean,
  destination?: string,
  fields?: unknown,
  activity?: unknown,
  scanDurationMs?: unknown,
): Promise<void> {
  const settings = await getSettings();
  const domain = getRegistrableDomain(pageUrl);
  if (domain && settings.allowlist.includes(domain)) {
    await clearTab(tabId);
    return;
  }

  await queueTabOperation(tabId, async () => {
    const state = await readTabState(tabId);
    const next =
      kind === "dom"
        ? applyDomSnapshot(state, frameId, signals)
        : applyNetworkObservation(state, signals);
    await writeTabState(tabId, next, settings, pageUrl);
  });

  if (kind === "network" && destination) {
    recordNetworkEvent(
      tabId,
      {
        destination,
        bytesOut: 0,
        bytesIn: 0,
        payloadBytes: 0,
        urlBytes: destination.length,
        channel: "network",
        panFingerprint: signals.includes("typed-card-egress"),
        encoded: signals.includes("cross-origin-card-payload"),
        ts: Date.now(),
      },
      pageUrl,
    );
    const postState = await readTabState(tabId);
    await maybeApplyMlRisk(tabId, pageUrl, settings, tabStateSignals(postState));
  }

  if (kind === "dom" && Array.isArray(fields) && fields.every(isFieldMeta)) {
    emitTestFields(
      tabId,
      frameId,
      fields,
      typeof scanDurationMs === "number" && Number.isFinite(scanDurationMs)
        ? scanDurationMs
        : undefined,
    );
  }

  // Network-derived signals carry the observed request destination in the
  // test log (the aggregated entry above records the page origin).
  if (kind === "network" && signals.length > 0) {
    const requestDestination = canonicalOrigin(destination);
    if (requestDestination) {
      const validActivity = isActivity(activity) ? activity : undefined;
      emitTestLog(
        [...new Set(signals)].map((ruleId) => ({
          ruleId,
          severity:
            ruleId === "typed-card-egress"
              ? ("danger" as const)
              : ("warn" as const),
          channel: validActivity?.channel ?? "network",
          destination: requestDestination,
          redactedPan: null,
          lastActivity: validActivity?.lastActivity ?? null,
          elapsedMs: validActivity?.elapsedMs ?? null,
          ts: Date.now(),
        })),
      );
    }
  }

  if (domain && hasCardField) {
    // Optional DNS sanity for trusted domains: a hosts-file hijack mapping a
    // known service to a private address would defeat domain-based trust.
    if (settings.dnsCheckEnabled && isKnownDomain(domain)) {
      const sanity = await checkDnsSanity(domain);
      if (sanity === "anomaly") {
        emitTestLog([
          {
            ruleId: "dns-anomaly",
            severity: "warn",
            channel: "dns",
            destination: null,
            redactedPan: null,
            ts: Date.now(),
          },
        ]);
        await queueTabOperation(tabId, async () => {
          const state = await readTabState(tabId);
          const next = applyNetworkObservation(state, ["dns-anomaly"]);
          await writeTabState(tabId, next, settings, pageUrl);
        });
      }
    }

    const reputation = await collectReputationSignals(domain, settings, {
      ageCache: domainAgeCache,
      safeBrowsingCache,
    });
    if (reputation.signals.length > 0) {
      await queueTabOperation(tabId, async () => {
        const state = await readTabState(tabId);
        const next = applyReputation(state, domain, reputation.signals);
        await writeTabState(tabId, next, settings, pageUrl);
      });
    }
    if (reputation.unavailable.length > 0) {
      const title = `CardGuard: lookup unavailable (${reputation.unavailable.join(", ")})`;
      void withCallback((callback) =>
        chrome.action.setTitle({ tabId, title }, callback),
      ).catch(() => errorBadge(tabId));
    }
  }
}

function handleWebRequest(
  details: chrome.webRequest.OnBeforeRequestDetails,
): undefined {
  if (details.tabId < 0) {
    return undefined;
  }

  const initiatorOrigin = canonicalOrigin(details.initiator);
  const destinationOrigin = canonicalOrigin(details.url);
  if (
    !initiatorOrigin ||
    !destinationOrigin ||
    isKnownProcessorOrigin(destinationOrigin) ||
    !requestHasCardLikePayload(details.requestBody)
  ) {
    return undefined;
  }

  // Same registrable domain = first-party-ish (lower weight, not exempt);
  // exact-origin generic payloads were previously ignored entirely.
  const initiatorDomain = getRegistrableDomain(details.initiator);
  const destinationDomain = getRegistrableDomain(details.url);
  const sameDomain =
    initiatorDomain !== null &&
    destinationDomain !== null &&
    initiatorDomain === destinationDomain;
  const signal: Signal = sameDomain
    ? "same-domain-card-payload"
    : "cross-origin-card-payload";

  const pageDomain = getRegistrableDomain(details.initiator);
  void getSettings()
    .then(async (settings) => {
      if (pageDomain && settings.allowlist.includes(pageDomain)) {
        return;
      }
      emitTestLog([
        {
          ruleId: signal,
          severity: "warn",
          channel: "webRequest",
          destination: destinationOrigin,
          redactedPan: null,
          ts: Date.now(),
        },
      ]);
      await queueTabOperation(details.tabId, async () => {
        const state = await readTabState(details.tabId);
        const next = applyNetworkObservation(state, [signal]);
        await writeTabState(
          details.tabId,
          next,
          settings,
          details.initiator,
        );
      });
    })
    .catch(() => errorBadge(details.tabId));
  return undefined;
}

function isContentSignalMessage(
  message: unknown,
): message is ContentSignalMessage {
  return (
    isRecord(message) &&
    message.type === "CARDGUARD_SIGNALS" &&
    isMessageKind(message.kind) &&
    Array.isArray(message.signals) &&
    (message.hasCardField === undefined ||
      typeof message.hasCardField === "boolean") &&
    (message.destination === undefined || typeof message.destination === "string")
  );
}

function isFrameDetachedMessage(
  message: unknown,
): message is FrameDetachedMessage {
  return isRecord(message) && message.type === "CARDGUARD_FRAME_DETACHED";
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (isFrameDetachedMessage(message)) {
    const tabId = sender.tab?.id;
    const frameId = sender.frameId ?? 0;
    if (typeof tabId === "number" && tabId >= 0 && frameId !== 0) {
      void queueTabOperation(tabId, async () => {
        const state = await readTabState(tabId);
        await sessionSet(stateKey(tabId), clearFrame(state, frameId));
      }).catch(() => undefined);
    }
    return false;
  }

  if (!isContentSignalMessage(message)) {
    return false;
  }

  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || tabId < 0) {
    sendResponse({ ok: false, reason: "missing-tab" });
    return false;
  }

  const frameId = sender.frameId ?? 0;
  const signals = normalizeSignals(message.signals);
  if (message.hasCardField === true && frameId !== 0) {
    try {
      chrome.tabs.sendMessage(
        tabId,
        { type: "CARDGUARD_REPUTATION_CONTEXT" },
        { frameId: 0 },
        () => {
          if (chrome.runtime.lastError) {
            errorBadge(tabId);
          }
        },
      );
    } catch {
      errorBadge(tabId);
    }
  }
  void updateFromContent(
    tabId,
    frameId,
    sender.tab?.url,
    message.kind,
    signals,
    message.hasCardField === true,
    message.destination,
    message.fields,
    message.activity,
    message.scanDurationMs,
  ).then(
    () => sendResponse({ ok: true }),
    () => {
      errorBadge(tabId);
      sendResponse({ ok: false, reason: "state-update-failed" });
    },
  );
  return true;
});

chrome.webRequest.onBeforeRequest.addListener(
  handleWebRequest,
  { urls: ["http://*/*", "https://*/*"] },
  ["requestBody"],
);

/**
 * Navigation lifecycle:
 * - `onCommitted` for the top frame is a real document change: clear all
 *   tab state. For a subframe it clears only that frame's DOM snapshot
 *   (network evidence of the page survives).
 * - History/fragment updates are same-document changes (SPA route changes):
 *   keep network and hook evidence intact and ask content scripts to resend
 *   their current DOM snapshot so stale DOM signals are replaced by fresh
 *   observations rather than discarded evidence.
 */
function onCommittedNavigation(
  details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
): void {
  if (details.tabId < 0) {
    return;
  }
  if (details.frameId === 0) {
    void clearTab(details.tabId).catch(() => errorBadge(details.tabId));
    return;
  }
  void queueTabOperation(details.tabId, async () => {
    const state = await readTabState(details.tabId);
    await sessionSet(stateKey(details.tabId), clearFrame(state, details.frameId));
  }).catch(() => errorBadge(details.tabId));
}

function onHistoryNavigation(
  details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
): void {
  if (details.tabId < 0) {
    return;
  }
  try {
    chrome.tabs.sendMessage(
      details.tabId,
      { type: "CARDGUARD_RECHECK" },
      { frameId: details.frameId },
      () => {
        void chrome.runtime.lastError;
      },
    );
  } catch {
    return;
  }
}

chrome.webNavigation.onCommitted.addListener(onCommittedNavigation);
chrome.webNavigation.onHistoryStateUpdated.addListener(onHistoryNavigation);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(onHistoryNavigation);

chrome.tabs.onRemoved.addListener((tabId) => {
  mlSessions.delete(tabId);
  void queueTabOperation(tabId, () => sessionRemove(stateKey(tabId))).catch(
    () => undefined,
  );
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[settingsKey]) {
    void refreshOpenTabs().catch(() => {
      chrome.action.setBadgeText({ text: "!" }, () => {
        void chrome.runtime.lastError;
      });
    });
  }
});
