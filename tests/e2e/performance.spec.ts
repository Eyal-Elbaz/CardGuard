import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Worker,
} from "@playwright/test";
import { resolve } from "node:path";

let extensionContext: BrowserContext;
let plainBrowser: Browser;
let extensionWorker: Worker | undefined;
let extensionId = "";

test.beforeAll(async () => {
  const extensionPath = resolve(process.cwd(), "dist/chrome");
  extensionContext = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--host-resolver-rules=MAP * 127.0.0.1",
    ],
  });
  const warmPage = await extensionContext.newPage();
  await warmPage.goto("http://shop.example.com:4173/health");
  extensionWorker =
    extensionContext
      .serviceWorkers()
      .find((serviceWorker) => serviceWorker.url().includes("background.js")) ??
    (await extensionContext.waitForEvent("serviceworker", {
      predicate: (serviceWorker) =>
        serviceWorker.url().includes("background.js"),
    }));
  extensionId = new URL(extensionWorker.url()).hostname;
  await warmPage.close();

  plainBrowser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--host-resolver-rules=MAP * 127.0.0.1"],
  });
});

test.afterAll(async () => {
  await extensionContext.close();
  await plainBrowser.close();
});

async function preparePage(
  context: BrowserContext,
  isExtensionPage: boolean,
): Promise<Page> {
  const page = await context.newPage();
  await context.route("http://api.example.net:4173/perf?*", (route) =>
    route.fulfill({ status: 204 }),
  );
  void isExtensionPage;
  // Scan durations are read through extension storage.session (test bridge),
  // not page DOM events.
  await page.goto(
    "http://shop.example.com:4173/fixtures/performance-heavy.html",
  );
  return page;
}

async function measureWorkload(
  page: Page,
  waitForCardScan: boolean,
): Promise<{
  requestMs: number;
  scanWorkMs: number | null;
}> {
  return page.evaluate(
    async ({ waitForCardScan }) => {
      const started = performance.now();
      const root = document.querySelector("#generated-content");
      if (!root) {
        throw new Error("Performance fixture root is missing");
      }

      const fragment = document.createDocumentFragment();
      for (let index = 0; index < 2_000; index += 1) {
        const row = document.createElement("div");
        const input = document.createElement("input");
        input.name = `search-${index}`;
        if (index === 0) {
          input.autocomplete = "cc-number";
        }
        row.append(input);
        if (index % 4 === 0) {
          const link = document.createElement("a");
          link.href = `/help/${index}`;
          link.textContent = `Help article ${index}`;
          row.append(link);
        }
        fragment.append(row);
      }
      root.append(fragment);

      const requests = Array.from({ length: 300 }, (_, index) =>
        fetch(`http://api.example.net:4173/perf?i=${index}`, {
          method: "POST",
          mode: "no-cors",
          body: "payload=ping",
        }),
      );
      await Promise.all(requests);
      const requestMs = performance.now() - started;

      if (!waitForCardScan) {
        return { requestMs, scanWorkMs: null };
      }

      // Scan duration arrives via the extension test bridge storage; the
      // page cannot read it (correct by design), so the harness polls the
      // worker instead — approximated here by waiting for the DOM snapshot
      // to land. The real assertion happens Node-side below.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return { requestMs, scanWorkMs: 0 };
    },
    { waitForCardScan },
  );
}

test("adds bounded work on a page with 2,000 inputs and 300 outbound requests", async () => {
  if (!extensionWorker || !extensionId) {
    throw new Error("CardGuard extension did not start");
  }
  const baselineContext = await plainBrowser.newContext();
  const baselinePage = await preparePage(baselineContext, false);
  const baseline = await measureWorkload(baselinePage, false);
  await baselineContext.close();

  const extensionPage = await preparePage(extensionContext, true);
  const extended = await measureWorkload(extensionPage, true);
  const requestOverhead = extended.requestMs - baseline.requestMs;

  // Read the scan duration persisted by the test bridge (storage.session).
  const tabId = await extensionWorker.evaluate(async (target) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url?.startsWith(target))?.id;
  }, extensionPage.url());
  let scanWorkMs: number | null = null;
  if (typeof tabId === "number") {
    await expect
      .poll(async () => {
        const value = await extensionWorker!.evaluate(async (id) => {
          const items = await chrome.storage.session.get(
            `cardguard-test-fields:${id}:0:scanMs`,
          );
          return items[`cardguard-test-fields:${id}:0:scanMs`];
        }, tabId);
        return typeof value === "number" ? value : null;
      })
      .not.toBeNull();
    scanWorkMs = (await extensionWorker.evaluate(async (id) => {
      const items = await chrome.storage.session.get(
        `cardguard-test-fields:${id}:0:scanMs`,
      );
      return items[`cardguard-test-fields:${id}:0:scanMs`];
    }, tabId)) as number;
  }

  console.info(
    `CardGuard heavy-page performance: request delta ${requestOverhead.toFixed(1)} ms; scan work ${scanWorkMs?.toFixed(1)} ms`,
  );
  expect(scanWorkMs).not.toBeNull();
  expect(scanWorkMs).toBeLessThan(50);
  expect(requestOverhead).toBeLessThan(250);
  await extensionPage.close();
});
