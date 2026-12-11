import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type Worker,
} from "@playwright/test";
import { resolve } from "node:path";

let context: BrowserContext;
let worker: Worker | undefined;
let extensionId = "";
let warmPage: Page;

test.beforeAll(async () => {
  const extensionPath = resolve(process.cwd(), "dist/chrome");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--host-resolver-rules=MAP * 127.0.0.1",
    ],
  });
  warmPage = await context.newPage();
  await warmPage.goto("http://shop.example.com:4173/health");
  worker =
    context
      .serviceWorkers()
      .find((serviceWorker) => serviceWorker.url().includes("background.js")) ??
    (await context.waitForEvent("serviceworker", {
      predicate: (serviceWorker) =>
        serviceWorker.url().includes("background.js"),
    }));
  extensionId = new URL(worker.url()).hostname;
});

test.afterAll(async () => {
  await warmPage.close();
  await context.close();
});

async function openSite(): Promise<Page> {
  const page = await context.newPage();
  await page.goto("http://shop.example.com:4173/fixtures/plain-top-level.html");
  return page;
}

async function currentTabId(): Promise<number> {
  if (!worker) {
    throw new Error("Extension service worker did not start");
  }
  const tabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    return tab?.id;
  });
  if (typeof tabId !== "number") {
    throw new Error("Active site tab has no id");
  }
  return tabId;
}

async function storedSignalCount(tabId: number): Promise<number> {
  return (
    (await worker?.evaluate(async (id) => {
      const state = (await chrome.storage.session.get(`tab:${id}`))[
        `tab:${id}`
      ] as
        | {
            dom?: Record<string, string[]>;
            network?: string[];
            reputation?: { signals?: string[] } | null;
          }
        | undefined;
      if (!state) {
        return 0;
      }
      const dom = Object.values(state.dom ?? {}).reduce(
        (total, signals) => total + signals.length,
        0,
      );
      return dom + (state.network?.length ?? 0) + (state.reputation?.signals?.length ?? 0);
    }, tabId)) ?? 0
  );
}

async function openPopupForTab(tabId: number, pageUrl: string): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(
    ({ targetTabId, targetUrl }) => {
      Object.defineProperty(chrome.tabs, "query", {
        configurable: true,
        value: () => Promise.resolve([{ id: targetTabId, url: targetUrl }]),
      });
    },
    { targetTabId: tabId, targetUrl: pageUrl },
  );
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(page.locator("#domain")).toHaveText("example.com");
  return page;
}

async function expectSnapshot(
  target: Page | ReturnType<Page["locator"]>,
  name: string,
  options: { fullPage?: boolean } = {},
): Promise<void> {
  // System font metrics differ between local Linux and ubuntu-latest CI runners.
  if (process.env.CI) {
    return;
  }
  await expect(target).toHaveScreenshot(name, {
    ...options,
    animations: "disabled",
  });
}

test("shows a closed-shadow inline badge and reasons near a focused card field", async () => {
  const page = await openSite();
  const cardField = page.locator("input").first();
  await cardField.focus();
  const badge = page.locator("cardguard-inline-badge");
  await expect(badge).toBeVisible();
  expect(
    await badge.evaluate((element) => (element as HTMLElement).shadowRoot),
  ).toBeNull();
  await expectSnapshot(badge, "inline-badge-collapsed.png");

  const box = await badge.boundingBox();
  if (!box) {
    throw new Error("Inline badge has no visible bounds");
  }
  await page.mouse.click(box.x + 36, box.y + box.height - 16);
  await expect
    .poll(async () => (await badge.boundingBox())?.height ?? 0)
    .toBeGreaterThan(box.height + 30);
  await expectSnapshot(badge, "inline-badge-expanded.png");
  await page.close();
});

test("renders the current tab score and only signal descriptions in the popup", async () => {
  const site = await openSite();
  const tabId = await currentTabId();
  await expect
    .poll(() => storedSignalCount(tabId))
    .toBeGreaterThan(0);

  const popup = await openPopupForTab(
    tabId,
    "http://shop.example.com:4173/fixtures/plain-top-level.html",
  );
  await expect(popup.locator("#score")).toHaveText("10");
  await expect(popup.locator("#signals")).toContainText(
    "Form submits over HTTP",
  );
  await expectSnapshot(popup.locator("body"), "popup-score.png");
  await popup.close();
  await site.close();
});

test("renders the settings page and its external-lookup defaults", async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator("h1")).toHaveText("CardGuard settings");
  await expect(page.locator("#rdap")).not.toBeChecked();
  await expect(page.locator("#safe-browsing")).not.toBeChecked();
  await expectSnapshot(page, "options-defaults.png", { fullPage: true });
  await page.close();
});

test("saves domain lists and opens a redacted false-positive issue", async () => {
  const site = await openSite();
  const tabId = await currentTabId();
  await expect.poll(() => storedSignalCount(tabId)).toBeGreaterThan(0);
  const popup = await openPopupForTab(
    tabId,
    "http://shop.example.com:4173/fixtures/plain-top-level.html",
  );

  let issueUrl = "";
  await context.route(
    "https://github.com/Eyal-Elbaz/CardGuard/issues/new**",
    async (route) => {
      issueUrl = route.request().url();
      await route.fulfill({ status: 200, body: "issue form" });
    },
  );
  await popup.getByRole("button", { name: "Report false positive" }).click();
  await expect.poll(() => issueUrl).not.toBe("");
  const query = new URL(issueUrl).searchParams;
  expect(query.get("title")).toBe("False positive: example.com");
  expect(query.get("body")).toContain("top-level-card-field");
  expect(query.get("body")).not.toContain("http");
  await popup.close();

  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator("#allowlist-entry").fill("example.net");
  await options.getByRole("button", { name: "Add trusted domain" }).click();
  await options.locator("#denylist-entry").fill("bad.example");
  await options.getByRole("button", { name: "Add denied domain" }).click();
  await options.locator("#sensitivity").fill("80");
  await options.getByRole("button", { name: "Save settings" }).click();
  await expect(options.locator("#save-status")).toHaveText(
    "Settings saved locally.",
  );
  const saved = await options.evaluate(async () => {
    const result = await chrome.storage.local.get("cardguard-settings");
    return result["cardguard-settings"];
  });
  expect(saved).toMatchObject({
    allowlist: ["example.net"],
    denylist: ["bad.example"],
    sensitivity: 80,
  });
  await options.close();
  await site.close();
});

test("trusts the current site from the popup and clears its signals", async () => {
  const site = await openSite();
  const tabId = await currentTabId();
  await expect.poll(() => storedSignalCount(tabId)).toBeGreaterThan(0);

  const popup = await openPopupForTab(
    tabId,
    "http://shop.example.com:4173/fixtures/plain-top-level.html",
  );
  await popup.getByRole("button", { name: "Trust this site" }).click();
  await expect(popup.locator("#status")).toHaveText(
    "example.com is now trusted.",
  );
  await expect(popup.locator("#score")).toHaveText("—");
  await expect(popup.locator("#level")).toHaveText("No card fields detected");

  const stored = await popup.evaluate(async () => {
    const result = await chrome.storage.local.get("cardguard-settings");
    return result["cardguard-settings"] as { allowlist?: string[] };
  });
  expect(stored.allowlist).toContain("example.com");

  await popup.evaluate(async () => {
    await chrome.storage.local.remove("cardguard-settings");
  });
  await popup.close();
  await site.close();
});

test("validates domain list entries, removes entries, and toggles API key", async () => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);

  const apiKey = options.locator("#api-key");
  await expect(apiKey).toBeDisabled();
  await options.locator("#safe-browsing").check();
  await expect(apiKey).toBeEnabled();

  await options.locator("#allowlist-entry").fill("https://example.com/pay");
  await options.getByRole("button", { name: "Add trusted domain" }).click();
  await expect(options.locator("#list-status")).toHaveText(
    "Enter a registrable domain only, such as example.com.",
  );
  await expect(options.locator("#allowlist li")).toHaveCount(0);

  await options.locator("#allowlist-entry").fill("trusted.example");
  await options.getByRole("button", { name: "Add trusted domain" }).click();
  await expect(options.locator("#allowlist li")).toHaveCount(1);
  await options.getByRole("button", { name: "Remove trusted.example" }).click();
  await expect(options.locator("#allowlist li")).toHaveCount(0);

  await options.close();
});
