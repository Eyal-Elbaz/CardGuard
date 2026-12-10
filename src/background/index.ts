import {
  extractCandidates,
  isKnownProcessorOrigin,
  looksLikeCardNumber,
  type Signal,
  type SignalScore,
} from "../core";
import { mergeSignals } from "./merge";

interface StoredTabState {
  signals: Signal[];
}

interface ContentSignalMessage {
  type: "CARDGUARD_SIGNALS";
  signals: unknown;
}

const signalValues: readonly Signal[] = [
  "top-level-card-field",
  "untrusted-iframe-origin",
  "cross-origin-form-action",
  "insecure-form-action",
  "hidden-card-field",
  "overlaid-card-field",
  "cross-origin-card-payload",
  "typed-card-egress",
];
const signalSet = new Set<string>(signalValues);
const tabQueues = new Map<number, Promise<void>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSignal(value: unknown): value is Signal {
  return typeof value === "string" && signalSet.has(value);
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

function sessionSet(key: string, value: StoredTabState): Promise<void> {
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

async function setBadge(tabId: number, score: SignalScore): Promise<void> {
  const color =
    score.level === "danger"
      ? "#c62828"
      : score.level === "warn"
        ? "#f9a825"
        : "#2e7d32";
  const text = score.score === 0 ? "0" : String(score.score).slice(0, 3);

  await withCallback((callback) =>
    chrome.action.setBadgeBackgroundColor({ tabId, color }, callback),
  );
  await withCallback((callback) =>
    chrome.action.setBadgeText({ tabId, text }, callback),
  );
}

function pushScore(tabId: number, score: SignalScore): Promise<void> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(
      tabId,
      { type: "CARDGUARD_SCORE_UPDATE", score },
      { frameId: 0 },
      () => {
        void chrome.runtime.lastError;
        resolve();
      },
    );
  });
}

async function updateTabSignals(
  tabId: number,
  incoming: readonly Signal[],
): Promise<SignalScore> {
  if (incoming.length === 0) {
    return { score: 0, level: "ok", reasons: [] };
  }

  return queueTabOperation(tabId, async () => {
    const stored = await sessionGet(stateKey(tabId));
    const previousSignals = isRecord(stored)
      ? normalizeSignals(stored.signals)
      : [];
    const merged = mergeSignals(previousSignals, incoming);
    await sessionSet(stateKey(tabId), { signals: merged.signals });
    await setBadge(tabId, merged.score);
    await pushScore(tabId, merged.score);
    return merged.score;
  });
}

async function clearTab(tabId: number): Promise<void> {
  await queueTabOperation(tabId, async () => {
    await sessionRemove(stateKey(tabId));
    await setBadge(tabId, { score: 0, level: "ok", reasons: [] });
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
    extractCandidates(payload).some(looksLikeCardNumber);

  for (const values of Object.values(body.formData ?? {})) {
    const entries = Array.isArray(values) ? values : [values];
    if (entries.some((value) => typeof value === "string" && inspect(value))) {
      return true;
    }
  }

  for (const entry of body.raw ?? []) {
    if (entry.bytes) {
      const decoded = new TextDecoder().decode(entry.bytes);
      if (inspect(decoded)) {
        return true;
      }
    }
  }

  return false;
}

function handleWebRequest(
  details: chrome.webRequest.OnBeforeRequestDetails,
): undefined {
  if (details.tabId === -1) {
    return undefined;
  }
  if (details.tabId < 0) {
    return undefined;
  }

  const initiatorOrigin = canonicalOrigin(details.initiator);
  const destinationOrigin = canonicalOrigin(details.url);
  if (
    !initiatorOrigin ||
    !destinationOrigin ||
    initiatorOrigin === destinationOrigin ||
    isKnownProcessorOrigin(destinationOrigin) ||
    !requestHasCardLikePayload(details.requestBody)
  ) {
    return undefined;
  }

  void updateTabSignals(details.tabId, ["cross-origin-card-payload"]).catch(
    () => errorBadge(details.tabId),
  );
  return undefined;
}

function isContentSignalMessage(
  message: unknown,
): message is ContentSignalMessage {
  return (
    isRecord(message) &&
    message.type === "CARDGUARD_SIGNALS" &&
    Array.isArray(message.signals)
  );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isContentSignalMessage(message)) {
    return false;
  }

  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || tabId < 0) {
    sendResponse({ ok: false, reason: "missing-tab" });
    return false;
  }

  const signals = normalizeSignals(message.signals);
  void updateTabSignals(tabId, signals).then(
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

function clearOnNavigation(
  details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
): void {
  if (details.frameId !== 0 || details.tabId < 0) {
    return;
  }
  void clearTab(details.tabId).catch(() => errorBadge(details.tabId));
}

chrome.webNavigation.onCommitted.addListener(clearOnNavigation);
chrome.webNavigation.onHistoryStateUpdated.addListener(clearOnNavigation);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(clearOnNavigation);

chrome.tabs.onRemoved.addListener((tabId) => {
  void queueTabOperation(tabId, () => sessionRemove(stateKey(tabId))).catch(
    () => undefined,
  );
});
