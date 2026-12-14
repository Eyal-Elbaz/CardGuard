import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { resolve } from "node:path";

interface FieldSnapshot {
  frame: "top-level" | "iframe";
  iframeOrigin: string | null;
  hidden: boolean;
  zeroSize: boolean;
  offscreen: boolean;
  overlaid: boolean;
  signals: string[];
}

interface ScanSnapshot {
  fields: FieldSnapshot[];
  signals: string[];
  assessment: {
    score: number;
    level: "ok" | "warn" | "danger";
    reasons: string[];
  };
}

declare global {
  interface Window {
    __cardGuardScans: ScanSnapshot[];
  }
}

let context: BrowserContext;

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
  await context.route("https://js.stripe.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><input autocomplete='cc-number' />",
    }),
  );
  await context.route("https://attacker.other.test/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><input autocomplete='cc-number' />",
    }),
  );
  await context.addInitScript(() => {
    window.__cardGuardScans = [];
    document.addEventListener("cardguard:scan", (event) => {
      window.__cardGuardScans.push((event as CustomEvent<ScanSnapshot>).detail);
    });
  });
});

test.afterAll(async () => {
  await context.close();
});

async function openFixture(page: Page, fixture: string): Promise<void> {
  await page.goto(`http://shop.example.test:4173/fixtures/${fixture}`);
}

async function latestScan(page: Page): Promise<ScanSnapshot | undefined> {
  return page.evaluate(() => window.__cardGuardScans.at(-1));
}

test("detects multilingual, top-level fields and unsafe form actions", async () => {
  const page = await context.newPage();
  await openFixture(page, "plain-top-level.html");

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(7);
  const scan = await latestScan(page);

  expect(scan?.fields.every((field) => field.frame === "top-level")).toBe(true);
  expect(scan?.signals).toEqual(
    expect.arrayContaining([
      "top-level-card-field",
      "insecure-form-action",
      "cross-origin-form-action",
    ]),
  );
  await page.close();
});

test("trusts a card field inside an allowlisted processor iframe", async () => {
  const page = await context.newPage();
  await openFixture(page, "processor-iframe.html");
  await expect
    .poll(() =>
      page
        .frames()
        .some((frame) => frame.url().startsWith("https://js.stripe.com/")),
    )
    .toBe(true);
  const processorFrame = page
    .frames()
    .find((frame) => frame.url().startsWith("https://js.stripe.com/"));

  if (!processorFrame) {
    throw new Error("Processor iframe did not load");
  }
  await expect
    .poll(async () =>
      processorFrame.evaluate(
        () => window.__cardGuardScans.at(-1)?.fields.length,
      ),
    )
    .toBe(1);

  const frameScan = await processorFrame.evaluate(() =>
    window.__cardGuardScans.at(-1),
  );
  expect(frameScan?.fields[0]).toMatchObject({
    frame: "iframe",
    iframeOrigin: "https://js.stripe.com",
  });
  expect(frameScan?.signals).not.toContain("untrusted-iframe-origin");
  expect(await latestScan(page)).toMatchObject({ signals: [] });
  await page.close();
});

test("flags a card field inside an untrusted iframe", async () => {
  const page = await context.newPage();
  await openFixture(page, "untrusted-iframe.html");
  await expect
    .poll(() =>
      page
        .frames()
        .some((frame) =>
          frame.url().startsWith("https://attacker.other.test/"),
        ),
    )
    .toBe(true);
  const untrustedFrame = page
    .frames()
    .find((frame) => frame.url().startsWith("https://attacker.other.test/"));

  if (!untrustedFrame) {
    throw new Error("Untrusted iframe did not load");
  }
  await expect
    .poll(async () =>
      untrustedFrame.evaluate(
        () => window.__cardGuardScans.at(-1)?.fields.length,
      ),
    )
    .toBe(1);

  const frameScan = await untrustedFrame.evaluate(() =>
    window.__cardGuardScans.at(-1),
  );
  expect(frameScan?.fields[0]).toMatchObject({
    frame: "iframe",
    iframeOrigin: "https://attacker.other.test",
  });
  expect(frameScan?.signals).toContain("untrusted-iframe-origin");
  await page.close();
});

test("suppresses top-level-card-field only for the form hosting a processor frame", async () => {
  const page = await context.newPage();
  await openFixture(page, "processor-plus-field.html");

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(2);
  const scan = await latestScan(page);
  // DOM order: the field next to the processor frame, then the unrelated one.
  const [processorFormField, unrelatedField] = scan?.fields ?? [];

  expect(processorFormField?.signals).not.toContain("top-level-card-field");
  expect(unrelatedField?.signals).toContain("top-level-card-field");
  await page.close();
});

test("flags a card field in an iframe inserted after page load", async () => {
  const page = await context.newPage();
  await openFixture(page, "dynamic-iframe.html");

  await expect
    .poll(() =>
      page
        .frames()
        .some((frame) =>
          frame.url().startsWith("https://attacker.other.test/"),
        ),
    )
    .toBe(true);
  const dynamicFrame = page
    .frames()
    .find((frame) => frame.url().startsWith("https://attacker.other.test/"));
  if (!dynamicFrame) {
    throw new Error("Dynamic iframe did not load");
  }

  await expect
    .poll(async () =>
      dynamicFrame.evaluate(
        () => window.__cardGuardScans.at(-1)?.signals ?? [],
      ),
    )
    .toContain("untrusted-iframe-origin");
  await page.close();
});

test("drops DOM signals after the card fields are removed", async () => {
  const page = await context.newPage();
  await openFixture(page, "plain-top-level.html");
  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBeGreaterThan(0);

  await page.evaluate(() => {
    for (const input of Array.from(document.querySelectorAll("input"))) {
      input.closest("form")?.remove();
      input.remove();
    }
  });

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(0);
  await expect
    .poll(async () => (await latestScan(page))?.signals)
    .toEqual([]);
  await page.close();
});

test("does not flag a below-the-fold card form as off-screen", async () => {
  const page = await context.newPage();
  await openFixture(page, "below-fold-checkout.html");

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(1);
  const scan = await latestScan(page);
  expect(scan?.fields[0]).toMatchObject({ offscreen: false, hidden: false });
  expect(scan?.signals).not.toContain("hidden-card-field");
  await page.close();
});

test("does not flag decorative UI on a trusted domain (regression: app-style checkout FPs)", async () => {
  const page = await context.newPage();
  // Served locally but on a host whose registrable domain is in the bundled
  // trusted-domain DB (namecheap.com — chosen because Chromium does not
  // HSTS-preload it, so plain http works locally), reproducing app-style
  // checkout layouts like chatgpt.com's checkout.
  await page.goto("http://checkout.namecheap.com:4173/fixtures/trusted-domain-decorations.html");

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(1);
  const scan = await latestScan(page);
  expect(scan?.fields[0]?.overlaid).toBe(false);
  expect(scan?.signals).not.toContain("overlaid-card-field");
  expect(scan?.signals).not.toContain("missing-support-links");
  expect(scan?.signals).not.toContain("urgency-text");
  await page.close();
});

test("flags hidden and covered fields and observes late fields in open shadow roots", async () => {
  const page = await context.newPage();
  await openFixture(page, "overlay-trick.html");

  await expect
    .poll(async () => (await latestScan(page))?.fields.length)
    .toBe(4);
  // Persistent overlays are confirmed after a short recheck delay; transient
  // decorations must never flag. Poll for the confirmed state.
  await expect
    .poll(async () => (await latestScan(page))?.fields[0]?.overlaid, {
      timeout: 5_000,
    })
    .toBe(true);
  const scan = await latestScan(page);

  expect(scan?.fields[0]).toMatchObject({ overlaid: true });
  expect(scan?.fields[1]).toMatchObject({
    hidden: true,
    offscreen: false,
    zeroSize: true,
  });
  expect(scan?.fields[2]).toMatchObject({
    hidden: false,
    offscreen: true,
    zeroSize: false,
  });
  expect(scan?.signals).toEqual(
    expect.arrayContaining([
      "top-level-card-field",
      "hidden-card-field",
      "overlaid-card-field",
    ]),
  );
  await page.close();
});
