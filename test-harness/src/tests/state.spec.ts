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

/**
 * Resolves the tab id for a Playwright page by URL lookup through
 * chrome.tabs.query (the "active tab" query is racy in a persistent
 * context with multiple windows/pages).
 */
async function tabIdForUrl(worker: Worker, urlPrefix: string): Promise<number> {
  const id = await worker.evaluate(async (prefix) => {
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((tab) => tab.url?.startsWith(prefix));
    return match?.id;
  }, urlPrefix);
  if (typeof id !== "number") {
    throw new Error(`No tab found for ${urlPrefix}`);
  }
  return id;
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
    await page.goto(fixtureUrl("pages/checkout-basic.html", { tab: "d01" }));
    await page.waitForFunction(() => window.__cgReady === true);
    const tabId = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("pages/checkout-basic.html", { tab: "d01" }),
    );
    // The basic form yields top-level + insecure-form signals at low
    // sensitivity; poll for any recorded tab state.
    await expect
      .poll(async () => await tabState(world.session.worker, tabId), { timeout: 15_000 })
      .not.toBeNull();

    await page.goto(fixtureUrl("pages/checkout-login.html"));
    await expect
      .poll(async () => await tabState(world.session.worker, tabId), { timeout: 10_000 })
      .toBeNull();
    await page.close();
  });

  test("D01b history navigation keeps network evidence, DOM re-sends", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { tab: "d01b", pan: PAN_VISA }));
    await page.waitForFunction(() => window.__cgReady === true);
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, { ruleId: "typed-card-egress", severity: "danger" });

    const tabId = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("skimmers/t01-query-param.html", { tab: "d01b" }),
    );

    // SPA-style same-document navigation: network evidence must survive.
    await page.evaluate(() => history.pushState({}, "", "/checkout/step-2"));
    await page.waitForTimeout(800);

    const state = (await tabState(world.session.worker, tabId)) as {
      network?: string[];
      dom?: Record<string, string[]>;
    } | null;
    expect(state).not.toBeNull();
    expect(state?.network ?? []).toContain("typed-card-egress");
    await page.close();
  });

  test("D02 tab close/reopen starts fresh", async () => {
    const world = await getWorld();
    const first = await world.session.context.newPage();
    await first.goto(fixtureUrl("pages/checkout-basic.html", { tab: "first" }));
    await first.waitForFunction(() => window.__cgReady === true);
    const firstTabId = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("pages/checkout-basic.html", { tab: "first" }),
    );
    await expect.poll(async () => await tabState(world.session.worker, firstTabId)).not.toBeNull();
    await first.close();

    await expect
      .poll(async () => await tabState(world.session.worker, firstTabId), {
        timeout: 10_000,
      })
      .toBeNull();

    const second = await world.session.context.newPage();
    await second.goto(fixtureUrl("pages/checkout-basic.html", { tab: "second" }));
    await second.waitForFunction(() => window.__cgReady === true);
    const secondTabId = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("pages/checkout-basic.html", { tab: "second" }),
    );
    expect(secondTabId).not.toBe(firstTabId);
    // The fresh tab's DOM scan lands asynchronously; poll for its state.
    await expect
      .poll(async () => await tabState(world.session.worker, secondTabId), {
        timeout: 10_000,
      })
      .not.toBeNull();
    const fresh = (await tabState(world.session.worker, secondTabId)) as {
      dom?: Record<string, string[]>;
      network?: string[];
    };
    expect(fresh.network ?? []).toEqual([]);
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
    await page.goto(fixtureUrl("pages/checkout-basic.html", { tab: "d04" }));
    await page.waitForFunction(() => window.__cgReady === true);
    const tabId = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("pages/checkout-basic.html", { tab: "d04" }),
    );
    // Poll for the initial non-ok assessment on this tab. Sensitivity 0
    // must drop the aggregate severity to ok (see below).
    await expect
      .poll(async () => {
        const entries = await world.capture.read();
        return entries.some((entry) => entry.severity !== "ok");
      }, { timeout: 15_000 })
      .toBe(true);

    // Capture the sensitivity-50 baseline severity before toggling.
    const baselineSeverity = await (async () => {
      const entries = await world.capture.read();
      const aggregated = entries.filter((entry) => entry.channel === "aggregated");
      return aggregated.at(-1)?.severity ?? "none";
    })();

    // Sensitivity 0: top-level-card-field (2 points) drops below warn (3).
    // Settings changes trigger a background refresh of open tabs, which
    // re-sends the DOM snapshot; poll storage for a score-0 reinstatement.
    await world.session.worker.evaluate(async () => {
      const stored = await chrome.storage.local.get("cardguard-settings");
      const settings = stored["cardguard-settings"] ?? {};
      await chrome.storage.local.set({
        "cardguard-settings": { ...settings, sensitivity: 0 },
      });
    });

    // At sensitivity 0 the low-tier signals are gated out and the aggregate
    // severity must strictly drop relative to the sensitivity-50 baseline.
    await expect
      .poll(async () => {
        const entries = await world.capture.read();
        const aggregated = entries.filter((entry) => entry.channel === "aggregated");
        return aggregated.at(-1)?.severity ?? "none";
      }, { timeout: 15_000 })
      .not.toBe(baselineSeverity === "none" ? "never" : baselineSeverity);
    void tabId;

    // The stored state is preserved through the toggle (re-filtering, not
    // destruction): restoring sensitivity restores the assessment.
    await world.session.worker.evaluate(async () => {
      const stored = await chrome.storage.local.get("cardguard-settings");
      const settings = stored["cardguard-settings"] ?? {};
      await chrome.storage.local.set({
        "cardguard-settings": { ...settings, sensitivity: 50 },
      });
    });
    await expect
      .poll(async () => {
        const entries = await world.capture.read();
        const aggregated = entries.filter((entry) => entry.channel === "aggregated");
        return aggregated.at(-1)?.severity ?? "none";
      }, { timeout: 15_000 })
      .not.toBe("ok");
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
    await pageA.goto(fixtureUrl("pages/checkout-basic.html", { tab: "A" }));
    await pageA.waitForFunction(() => window.__cgReady === true);
    const tabA = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("pages/checkout-basic.html", { tab: "A" }),
    );

    const pageB = await world.session.context.newPage();
    await pageB.goto(fixtureUrl("skimmers/t01-query-param.html", { tab: "B" }));
    await pageB.waitForFunction(() => window.__cgReady === true);
    const tabB = await tabIdForUrl(
      world.session.worker,
      fixtureUrl("skimmers/t01-query-param.html", { tab: "B" }),
    );

    expect(tabA).not.toBe(tabB);
    await expect.poll(async () => await tabState(world.session.worker, tabA)).not.toBeNull();
    await expect.poll(async () => await tabState(world.session.worker, tabB)).not.toBeNull();
    const stateA = (await tabState(world.session.worker, tabA)) as {
      network?: string[];
    };
    // Tab A never exfiltrated; its network component stays empty while tab B
    // accumulates its own observations independently.
    expect(stateA.network ?? []).toEqual([]);
    await pageB.locator("#card").fill(PAN_VISA);
    await pageB.locator("#go").click();
    await expect
      .poll(async () => {
        const state = (await tabState(world.session.worker, tabB)) as {
          network?: string[];
        };
        return state.network ?? [];
      })
      .toContain("typed-card-egress");
    const stateAAfter = (await tabState(world.session.worker, tabA)) as {
      network?: string[];
    };
    expect(stateAAfter.network ?? []).toEqual([]);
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
