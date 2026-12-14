import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  registrableDomain,
  thresholdsForSensitivity,
  type CardGuardSettings,
} from "../core";

const settingsKey = "cardguard-settings";
let settings: CardGuardSettings = { ...DEFAULT_SETTINGS };

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing settings element: ${id}`);
  }
  return found as T;
}

function getSettings(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(settingsKey, (items) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("settings-read-failed"));
        return;
      }
      resolve(items[settingsKey]);
    });
  });
}

function saveSettings(): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [settingsKey]: settings }, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error("settings-save-failed"));
        return;
      }
      resolve();
    });
  });
}

function renderDomainList(listName: "allowlist" | "denylist"): void {
  const list = element<HTMLUListElement>(listName);
  list.replaceChildren();
  for (const domain of settings[listName]) {
    const item = document.createElement("li");
    item.className = "domain-entry";
    const label = document.createElement("span");
    label.textContent = domain;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${domain}`);
    remove.addEventListener("click", () => {
      settings[listName] = settings[listName].filter(
        (entry) => entry !== domain,
      );
      renderDomainList(listName);
    });
    item.append(label, remove);
    list.append(item);
  }
}

function renderSensitivity(): void {
  const slider = element<HTMLInputElement>("sensitivity");
  const sensitivity = Number.parseInt(slider.value, 10);
  settings.sensitivity = sensitivity;
  element("sensitivity-value").textContent = `${sensitivity}%`;
  const thresholds = thresholdsForSensitivity(sensitivity);
  element("thresholds").textContent =
    `Warn at ${thresholds.warn} points; danger at ${thresholds.danger} points.`;
}

function renderSettings(): void {
  element<HTMLInputElement>("rdap").checked = settings.rdapEnabled;
  element<HTMLInputElement>("safe-browsing").checked =
    settings.safeBrowsingEnabled;
  element<HTMLInputElement>("api-key").value = settings.safeBrowsingApiKey;
  element<HTMLInputElement>("api-key").disabled = !settings.safeBrowsingEnabled;
  element<HTMLInputElement>("lookalike").checked = settings.lookalikeEnabled;
  element<HTMLInputElement>("blocklists").checked = settings.blocklistsEnabled;
  element<HTMLInputElement>("heuristics").checked = settings.heuristicsEnabled;
  element<HTMLInputElement>("dns-check").checked = settings.dnsCheckEnabled;
  element<HTMLInputElement>("ml-scoring").checked = settings.mlScoringEnabled;
  element<HTMLInputElement>("sensitivity").value = String(settings.sensitivity);
  renderSensitivity();
  renderDomainList("allowlist");
  renderDomainList("denylist");
}

function normalizeDomainInput(value: string): string | null {
  const input = value.trim().toLowerCase().replace(/\.$/, "");
  if (
    !input ||
    input.includes("/") ||
    input.includes(":") ||
    input.includes("@") ||
    input.includes("?")
  ) {
    return null;
  }
  const domain = registrableDomain(input);
  return domain && domain === input ? domain : null;
}

function addDomain(listName: "allowlist" | "denylist", inputId: string): void {
  const input = element<HTMLInputElement>(inputId);
  const domain = normalizeDomainInput(input.value);
  if (!domain) {
    element("list-status").textContent =
      "Enter a registrable domain only, such as example.com.";
    return;
  }
  settings[listName] = [...new Set([...settings[listName], domain])];
  input.value = "";
  element("list-status").textContent =
    `${domain} added. Save settings to apply it.`;
  renderDomainList(listName);
}

function bindCheckbox(
  id: string,
  key: keyof Pick<
    CardGuardSettings,
    | "rdapEnabled"
    | "safeBrowsingEnabled"
    | "lookalikeEnabled"
    | "blocklistsEnabled"
    | "heuristicsEnabled"
    | "dnsCheckEnabled"
    | "mlScoringEnabled"
  >,
): void {
  element<HTMLInputElement>(id).addEventListener("change", (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    settings[key] = checked;
    if (key === "safeBrowsingEnabled") {
      element<HTMLInputElement>("api-key").disabled =
        !settings.safeBrowsingEnabled;
    }
    if (key === "dnsCheckEnabled") {
      void updateDnsPermission(checked);
    }
  });
}

async function updateDnsPermission(checked: boolean): Promise<void> {
  const api = (globalThis as { chrome?: { dns?: unknown } }).chrome;
  if (api?.dns === undefined) {
    element("dns-status").textContent =
      "DNS checks are unavailable in this browser.";
    settings.dnsCheckEnabled = false;
    element<HTMLInputElement>("dns-check").checked = false;
    return;
  }
  try {
    if (checked) {
      // @types/chrome does not yet declare the "dns" permission.
      const permission = "dns" as chrome.runtime.ManifestPermission;
      const granted = await chrome.permissions.request({
        permissions: [permission],
      });
      if (!granted) {
        settings.dnsCheckEnabled = false;
        element<HTMLInputElement>("dns-check").checked = false;
        element("dns-status").textContent =
          "DNS permission denied; check stays off.";
        return;
      }
      element("dns-status").textContent = "DNS spoof check enabled.";
      return;
    }
    await chrome.permissions.remove({
      permissions: ["dns" as chrome.runtime.ManifestPermission],
    });
    element("dns-status").textContent = "";
  } catch {
    settings.dnsCheckEnabled = false;
    element<HTMLInputElement>("dns-check").checked = false;
    element("dns-status").textContent = "Unable to update DNS permission.";
  }
}

bindCheckbox("rdap", "rdapEnabled");
bindCheckbox("safe-browsing", "safeBrowsingEnabled");
bindCheckbox("lookalike", "lookalikeEnabled");
bindCheckbox("blocklists", "blocklistsEnabled");
bindCheckbox("heuristics", "heuristicsEnabled");
bindCheckbox("dns-check", "dnsCheckEnabled");
bindCheckbox("ml-scoring", "mlScoringEnabled");

element<HTMLInputElement>("sensitivity").addEventListener(
  "input",
  renderSensitivity,
);
element<HTMLFormElement>("allowlist-form").addEventListener(
  "submit",
  (event) => {
    event.preventDefault();
    addDomain("allowlist", "allowlist-entry");
  },
);
element<HTMLFormElement>("denylist-form").addEventListener(
  "submit",
  (event) => {
    event.preventDefault();
    addDomain("denylist", "denylist-entry");
  },
);
element<HTMLInputElement>("api-key").addEventListener("input", (event) => {
  settings.safeBrowsingApiKey = (event.currentTarget as HTMLInputElement).value;
});
element<HTMLButtonElement>("save").addEventListener("click", async () => {
  try {
    await saveSettings();
    element("save-status").textContent = "Settings saved locally.";
  } catch {
    element("save-status").textContent = "Unable to save settings.";
  }
});

void getSettings()
  .then((value) => {
    settings = normalizeSettings(value);
    renderSettings();
  })
  .catch(() => {
    element("save-status").textContent =
      "Unable to load settings; defaults are shown.";
    renderSettings();
  });
