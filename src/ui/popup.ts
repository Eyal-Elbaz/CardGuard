import {
  normalizeSettings,
  registrableDomain,
  scoreSignalsForSensitivity,
  type Signal,
} from "../core";
import {
  isValidTabState,
  visibleSignals,
} from "../background/tab-state";

const settingsKey = "cardguard-settings";
const signalNames = new Set<Signal>([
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
]);
const signalDescriptions: Record<Signal, string> = {
  "top-level-card-field": "Card field is in the top-level page",
  "untrusted-iframe-origin": "Card field is in an untrusted iframe",
  "cross-origin-form-action": "Form submits to a different registrable domain",
  "insecure-form-action": "Form submits over HTTP",
  "hidden-card-field": "Card field is hidden or offscreen",
  "overlaid-card-field": "Card field is covered by another element",
  "cross-origin-card-payload": "Card-like payload sent cross-origin",
  "same-domain-card-payload": "Card-like payload sent to a same-domain endpoint",
  "typed-card-egress": "Typed card data matched an outgoing payload",
  "domain-age-under-30-days": "Domain registered less than 30 days ago",
  "domain-age-under-90-days": "Domain registered less than 90 days ago",
  "lookalike-domain": "Domain resembles a known brand",
  "brand-domain-mismatch": "Page brand does not match the domain",
  "blocklisted-domain": "Domain appears in a bundled threat list",
  "safe-browsing-match": "Google Web Risk hash-prefix match",
  "denylisted-domain": "Domain is on your denylist",
  "dns-anomaly": "Domain resolves to an unusual (possibly spoofed) address",
  "ml-risk": "On-device ML flagged elevated session risk",
  "missing-support-links": "No contact, refund, or terms link found",
  "urgency-text": "Urgent or countdown-style wording found",
};

let activeTabId: number | null = null;
let activeDomain: string | null = null;
let currentSignals: Signal[] = [];
let currentSettings = normalizeSettings(undefined);

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing popup element: ${id}`);
  }
  return found as T;
}

function storageGet(
  area: chrome.storage.StorageArea,
  key: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    area.get(key, (items) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("storage-read-failed"));
        return;
      }
      resolve(items);
    });
  });
}

function storageSet(
  area: chrome.storage.StorageArea,
  value: Record<string, unknown>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    area.set(value, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("storage-write-failed"));
        return;
      }
      resolve();
    });
  });
}

function signalsFromStored(value: unknown): Signal[] {
  if (!isValidTabState(value)) {
    return [];
  }
  return visibleSignals(value, currentSettings, activeDomain).filter(
    (signal) => signalNames.has(signal),
  );
}

function render(): void {
  const score =
    currentSignals.length > 0
      ? scoreSignalsForSensitivity(
          currentSignals,
          currentSettings.sensitivity,
        )
      : null;
  element("summary-card").dataset.level = score ? score.level : "idle";
  element("domain").textContent =
    activeDomain ?? "This page has no registrable domain.";
  element("score").textContent = score ? String(score.score) : "—";
  element("level").textContent = score
    ? score.level === "danger"
      ? "High risk"
      : score.level === "warn"
        ? "Review this page"
        : "No warning signals"
    : "No card fields detected";

  const list = element<HTMLUListElement>("signals");
  list.replaceChildren();
  if (currentSignals.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No card fields detected.";
    list.append(item);
  } else {
    for (const signal of currentSignals) {
      const item = document.createElement("li");
      item.textContent = signalDescriptions[signal];
      list.append(item);
    }
  }

  element<HTMLButtonElement>("trust").disabled =
    activeDomain === null || activeTabId === null;
  element<HTMLButtonElement>("report").disabled = activeDomain === null;
}

async function loadTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  activeTabId = typeof tab?.id === "number" ? tab.id : null;
  if (typeof tab?.url === "string") {
    try {
      activeDomain = registrableDomain(new URL(tab.url).hostname);
    } catch {
      activeDomain = null;
    }
  }

  if (activeTabId === null) {
    render();
    return;
  }

  const settingsResult = await storageGet(chrome.storage.local, settingsKey);
  currentSettings = normalizeSettings(settingsResult[settingsKey]);
  const stateKey = `tab:${activeTabId}`;
  const stateResult = await storageGet(chrome.storage.session, stateKey);
  currentSignals = signalsFromStored(stateResult[stateKey]);
  render();
}

element<HTMLButtonElement>("trust").addEventListener("click", async () => {
  if (!activeDomain || activeTabId === null) {
    return;
  }
  const tabId = activeTabId;
  const result = await storageGet(chrome.storage.local, settingsKey);
  const settings = normalizeSettings(result[settingsKey]);
  settings.allowlist = [...new Set([...settings.allowlist, activeDomain])];
  await storageSet(chrome.storage.local, { [settingsKey]: settings });
  await new Promise<void>((resolve, reject) => {
    chrome.storage.session.remove(`tab:${tabId}`, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("storage-remove-failed"));
        return;
      }
      resolve();
    });
  });
  await new Promise<void>((resolve, reject) => {
    chrome.action.setBadgeText({ tabId, text: "0" }, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("badge-update-failed"));
        return;
      }
      resolve();
    });
  });
  currentSignals = [];
  render();
  element("status").textContent = `${activeDomain} is now trusted.`;
});

element<HTMLButtonElement>("report").addEventListener("click", () => {
  if (!activeDomain) {
    return;
  }
  const issue = new URL("https://github.com/Eyal-Elbaz/CardGuard/issues/new");
  issue.searchParams.set("title", `False positive: ${activeDomain}`);
  issue.searchParams.set(
    "body",
    `Domain: ${activeDomain}\nSignals: ${currentSignals.join(", ") || "none"}`,
  );
  void chrome.tabs.create({ url: issue.href });
});

element<HTMLAnchorElement>("options").addEventListener("click", (event) => {
  event.preventDefault();
  void chrome.runtime.openOptionsPage();
});

void loadTab().catch(() => {
  element("status").textContent = "Unable to load this tab's CardGuard score.";
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "session" && activeTabId !== null) {
    const change = changes[`tab:${activeTabId}`];
    if (change) {
      currentSignals = signalsFromStored(change.newValue);
      render();
    }
  }
  if (areaName !== "local" || !changes[settingsKey]) {
    return;
  }
  currentSettings = normalizeSettings(changes[settingsKey].newValue);
  render();
});
