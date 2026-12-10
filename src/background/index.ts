import {
  extractCandidates,
  isKnownProcessorOrigin,
  looksLikeCardNumber,
  normalizeSettings,
  registrableDomain,
  type Signal,
  type SignalScore,
  type CardGuardSettings,
} from "../core";
import { mergeSignals } from "./merge";
import {
  collectReputationSignals,
  type DomainAgeCache,
  type SafeBrowsingCache,
} from "./reputation";

interface StoredTabState {
  signals: Signal[];
}

interface ContentSignalMessage {
  type: "CARDGUARD_SIGNALS";
  signals: unknown;
  hasCardField?: unknown;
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
  "typed-card-egress",
  "domain-age-under-30-days",
  "domain-age-under-90-days",
  "lookalike-domain",
  "brand-domain-mismatch",
  "blocklisted-domain",
  "safe-browsing-match",
  "denylisted-domain",
  "missing-support-links",
  "urgency-text",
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
  settings: CardGuardSettings,
): Promise<SignalScore> {
  return queueTabOperation(tabId, async () => {
    const stored = await sessionGet(stateKey(tabId));
    const previousSignals = isRecord(stored)
      ? normalizeSignals(stored.signals)
      : [];
    const merged = mergeSignals(
      previousSignals,
      incoming,
      settings.sensitivity,
    );
    await sessionSet(stateKey(tabId), { signals: merged.signals });
    await setBadge(tabId, merged.score);
    await pushScore(tabId, merged.score);
    return merged.score;
  });
}

async function clearTab(tabId: number): Promise<void> {
  await queueTabOperation(tabId, async () => {
    await sessionRemove(stateKey(tabId));
    const score: SignalScore = { score: 0, level: "ok", reasons: [] };
    await setBadge(tabId, score);
    await pushScore(tabId, score);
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

function filterPageSignals(
  signals: readonly Signal[],
  settings: CardGuardSettings,
): Signal[] {
  return signals.filter((signal) => {
    if (
      !settings.lookalikeEnabled &&
      ["lookalike-domain", "brand-domain-mismatch"].includes(signal)
    ) {
      return false;
    }
    if (
      !settings.heuristicsEnabled &&
      ["missing-support-links", "urgency-text"].includes(signal)
    ) {
      return false;
    }
    return true;
  });
}

function filterStoredSignals(
  signals: readonly Signal[],
  settings: CardGuardSettings,
  domain: string | null,
): Signal[] {
  return filterPageSignals(signals, settings).filter((signal) => {
    if (
      !settings.rdapEnabled &&
      ["domain-age-under-30-days", "domain-age-under-90-days"].includes(signal)
    ) {
      return false;
    }
    if (!settings.safeBrowsingEnabled && signal === "safe-browsing-match") {
      return false;
    }
    if (!settings.blocklistsEnabled && signal === "blocklisted-domain") {
      return false;
    }
    if (
      signal === "denylisted-domain" &&
      (!domain || !settings.denylist.includes(domain))
    ) {
      return false;
    }
    return true;
  });
}

async function refreshStoredTab(
  tabId: number,
  pageUrl: string | undefined,
  settings: CardGuardSettings,
): Promise<void> {
  await queueTabOperation(tabId, async () => {
    const stored = await sessionGet(stateKey(tabId));
    if (!isRecord(stored)) {
      return;
    }
    const domain = getRegistrableDomain(pageUrl);
    if (domain && settings.allowlist.includes(domain)) {
      await sessionRemove(stateKey(tabId));
      const empty: SignalScore = { score: 0, level: "ok", reasons: [] };
      await setBadge(tabId, empty);
      await pushScore(tabId, empty);
      return;
    }

    const previousSignals = normalizeSignals(stored.signals);
    const signals = filterStoredSignals(previousSignals, settings, domain);
    const score = mergeSignals([], signals, settings.sensitivity).score;
    if (signals.length > 0) {
      await sessionSet(stateKey(tabId), { signals });
    } else {
      await sessionRemove(stateKey(tabId));
    }
    await setBadge(tabId, score);
    await pushScore(tabId, score);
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
  pageUrl: string | undefined,
  signals: readonly Signal[],
  hasCardField: boolean,
): Promise<void> {
  const settings = await getSettings();
  const domain = getRegistrableDomain(pageUrl);
  if (domain && settings.allowlist.includes(domain)) {
    await clearTab(tabId);
    return;
  }

  const combined = filterPageSignals(signals, settings);
  if (domain && hasCardField && settings.denylist.includes(domain)) {
    combined.push("denylisted-domain");
  }
  await updateTabSignals(tabId, [...new Set(combined)], settings);

  if (domain && hasCardField) {
    const reputation = await collectReputationSignals(domain, settings, {
      ageCache: domainAgeCache,
      safeBrowsingCache,
    });
    if (reputation.signals.length > 0) {
      await updateTabSignals(tabId, reputation.signals, settings);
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

  const pageDomain = getRegistrableDomain(details.initiator);
  void getSettings()
    .then((settings) => {
      if (pageDomain && settings.allowlist.includes(pageDomain)) {
        return;
      }
      return updateTabSignals(
        details.tabId,
        ["cross-origin-card-payload"],
        settings,
      );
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
    Array.isArray(message.signals) &&
    (message.hasCardField === undefined ||
      typeof message.hasCardField === "boolean")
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
  if (message.hasCardField === true && (sender.frameId ?? 0) !== 0) {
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
    sender.tab?.url,
    signals,
    message.hasCardField === true,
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

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[settingsKey]) {
    void refreshOpenTabs().catch(() => {
      chrome.action.setBadgeText({ text: "!" }, () => {
        void chrome.runtime.lastError;
      });
    });
  }
});
