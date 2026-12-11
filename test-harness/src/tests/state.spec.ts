import { expect, test, type Worker } from "@playwright/test";
import { expectAlert } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness, resetWorld } from "./harness-world";
import { PAN_VISA, PAN_VISA_ALT } from "./helpers";

/**
 * State-management suite (D01-D07): navigation clears, tab isolation,
 * frame removal deregistration, live settings changes, DOM-removal cleanup,
 * and re-registration after an extension restart equivalent.
 */

async function tabState(worker: Worker, tabId: number): Promise<unknown> {
  return worker.evaluate(async (id) => {
    const items = await chrome.storage.session.get(`tab:${id}`);
    return items[`tab:${id}`] ?? null;
  }, tabId);
}

async function activeTabId(worker: Worker): Promise<number> {
  const id = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id;
  });
  if (typeof id !== "number") {
    throw new Error("No active tab id");
  }
  return id;
}

test.describe("state management", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  test("D01 navigation mid-checkout clears signals (no stale alert)", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-basic.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    const tabId = await activeTabId(world.session.worker);
    await expect.poll(async () => await tabState(world.session.worker, tabId)).not.toBeNull();

    await page.goto(fixtureUrl("pages/checkout-login.html"));
    await expect
      .poll(async () => await tabState(world.session.worker, tabId), { timeout: 10_000 })
      .toBeNull();
    await page.close();
  });

  test("D02 tab close/reopen starts fresh", async () => {
    const world = await getWorld();
    const first = await world.session.context.newPage();
    await first.goto(fixtureUrl("pages/checkout-basic.html"));
    await first.waitForFunction(() => window.__cgReady === true);
    const firstTabId = await activeTabId(world.session.worker);
    await expect.poll(async () => await tabState(world.session.worker, firstTabId)).not.toBeNull();
    await first.close();

    const second = await world.session.context.newPage();
    await second.goto(fixtureUrl("pages/checkout-basic.html"));
    await second.waitForFunction(() => window.__cgReady === true);
    const secondTabId = await activeTabId(world.session.worker);
    expect(secondTabId).not.toBe(firstTabId);
    const fresh = (await tabState(world.session.worker, secondTabId)) as
      | { dom?: Record<string, string[]>; network?: string[] }
      | null;
    expect(fresh).not.toBeNull();
    expect(fresh?.network ?? []).toEqual([]);
    await second.close();
  });

  test("D03 frame removal deregisters its signals", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-multiframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    const tabId = await activeTabId(world.session.worker);
    await expect
      .poll(async () => {
        const state = (await tabState(world.session.worker, tabId)) as
          | { dom?: Record<string, string[]> }
          | null;
        return Object.values(state?.dom ?? {}).flat();
      })
      .toContain("untrusted-iframe-origin");

    await page.evaluate(() => {
      document
        .querySelector('iframe[src*="unknown"]')
        ?.remove();
    });
    await expect
      .poll(async () => {
        const state = (await tabState(world.session.worker, tabId)) as
          | { dom?: Record<string, string[]> }
          | null;
        return Object.values(state?.dom ?? {}).flat();
      }, { timeout: 10_000 })
      .not.toContain("untrusted-iframe-origin");
    await page.close();
  });

  test("D04 sensitivity changes apply without restart", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-basic.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    await expectAlert(world.capture, { ruleId: "top-level-card-field", severity: "warn" });

    // Sensitivity 0: top-level-card-field (2 points) drops below warn (3).
    await world.session.worker.evaluate(async () => {
      const stored = await chrome.storage.local.get("cardguard-settings");
      const settings = stored["cardguard-settings"] ?? {};
      await chrome.storage.local.set({
        "cardguard-settings": { ...settings, sensitivity: 0 },
      });
    });
    await expect
      .poll(async () => {
        const entries = await world.capture.read();
        const recent = entries.filter((entry) => entry.ruleId === "top-level-card-field");
        return recent.at(-1)?.severity;
      }, { timeout: 10_000 })
      .toBe("ok");
    await page.close();
  });

  test("D05 stale signals drop when DOM fields are removed", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-basic.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    const tabId = await activeTabId(world.session.worker);
    await expect.poll(async () => await tabState(world.session.worker, tabId)).not.toBeNull();

    await page.evaluate(() => document.querySelector("form")?.remove());
    await expect
      .poll(async () => await tabState(world.session.worker, tabId), { timeout: 10_000 })
      .toBeNull();
    await page.close();
  });

  test("D06 concurrent observations in two tabs are isolated", async () => {
    const world = await getWorld();
    const pageA = await world.session.context.newPage();
    await pageA.goto(fixtureUrl("pages/checkout-basic.html"));
    await pageA.waitForFunction(() => window.__cgReady === true);
    const tabA = await activeTabId(world.session.worker);

    const pageB = await world.session.context.newPage();
    await pageB.goto(fixtureUrl("pages/checkout-basic.html"));
    await pageB.waitForFunction(() => window.__cgReady === true);
    const tabB = await activeTabId(world.session.worker);

    expect(tabA).not.toBe(tabB);
    const stateA = await tabState(world.session.worker, tabA);
    const stateB = await tabState(world.session.worker, tabB);
    expect(stateA).not.toBeNull();
    expect(stateB).not.toBeNull();
    expect(stateA).not.toStrictEqual(stateB);
    await pageA.close();
    await pageB.close();
  });

  test("D07 hooks re-register after an extension-context restart", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, { ruleId: "typed-card-egress", severity: "danger" });
    await page.close();

    // Restart-equivalent: tear down the persistent context so the next
    // getWorld() relaunches (a true disable/re-enable toggle needs
    // chrome.management, which CardGuard does not request; documented in
    // docs/TESTING.md).
    await world.session.close();
    resetWorld();

    const freshWorld = await getWorld();
    const page2 = await freshWorld.session.context.newPage();
    await page2.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA_ALT }));
    await page2.locator("#card").fill(PAN_VISA_ALT);
    await page2.locator("#go").click();
    await expectAlert(freshWorld.capture, { ruleId: "typed-card-egress", severity: "danger" });
    await page2.close();
  });
});
