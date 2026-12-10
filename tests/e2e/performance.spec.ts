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
  if (isExtensionPage) {
    await page.addInitScript(() => {
      window.__cardGuardScanTimes = [];
      document.addEventListener("cardguard:scan", (event) => {
        const detail = (
          event as CustomEvent<{
            fields?: unknown[];
            scanDurationMs?: number;
          }>
        ).detail;
        if (detail.fields && detail.fields.length > 0) {
          window.__cardGuardScanTimes.push(detail.scanDurationMs ?? -1);
        }
      });
    });
  }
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

      const scanDeadline = performance.now() + 3_000;
      while (
        window.__cardGuardScanTimes.length === 0 &&
        performance.now() < scanDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const scan = window.__cardGuardScanTimes[0];
      if (typeof scan !== "number") {
        throw new Error("CardGuard did not scan the generated card field");
      }
      return { requestMs, scanWorkMs: scan };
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

  console.info(
    `CardGuard heavy-page performance: request delta ${requestOverhead.toFixed(1)} ms; scan work ${extended.scanWorkMs?.toFixed(1)} ms`,
  );
  expect(extended.scanWorkMs).not.toBeNull();
  expect(extended.scanWorkMs).toBeLessThan(50);
  expect(requestOverhead).toBeLessThan(250);
  await extensionPage.close();
});

declare global {
  interface Window {
    __cardGuardScanTimes: number[];
  }
}
