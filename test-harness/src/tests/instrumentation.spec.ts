import { expect, test } from "@playwright/test";
import { expectAlert } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";
import { PAN_VISA } from "./helpers";

/**
 * Self-test of the test harness: proves the gated SW log bridge actually
 * emits assessments for a known-true case, and proves page context cannot
 * see the instrumentation.
 */
test.describe("instrumentation @pr", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  test("bridge emits a danger assessment for the known-true B01 case", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();

    const entry = await expectAlert(world.capture, {
      ruleId: "typed-card-egress",
      severity: "danger",
    });
    expect(entry.redactedPan).toBeNull();
    expect(entry.ts).toBeGreaterThan(0);
    await page.close();
  });

  test("instrumentation is not observable from page context", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-basic.html"));
    const visibleGlobals = await page.evaluate(() =>
      Object.keys(window).filter((key) => key.toLowerCase().includes("cardguard")),
    );
    // Production page-facing channels (cardguard:scan events, badge host) are
    // DOM APIs, not window globals; the test bridge must add none.
    expect(visibleGlobals).toEqual([]);
    await page.close();
  });

  test("console bridge status is reported (best effort, storage is authoritative)", async () => {
    const world = await getWorld();
    // Run the known-true case first so both channels had a chance to fire.
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, { ruleId: "typed-card-egress" });
    await page.close();

    // The storage bridge is the authoritative capture and must be non-empty;
    // console surfacing depends on the Playwright version and is recorded as
    // an annotation for the report, not asserted.
    const entries = await world.capture.read();
    expect(entries.length).toBeGreaterThan(0);
    test.info().annotations.push({
      type: "consoleBridgeObserved",
      description: String(world.capture.consoleBridgeObserved()),
    });
  });
});
