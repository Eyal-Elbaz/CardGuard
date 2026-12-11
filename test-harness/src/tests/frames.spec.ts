import { expect, test } from "@playwright/test";
import { expectAlert, expectNoAlert } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";
import { PAN_VISA } from "./helpers";

/**
 * Frame & processor handling suite (C01-C08). Processor frame origins are
 * route-stubbed locally; the unknown frame receives a card-entry page so
 * frame-origin assessment can be observed.
 */

test.describe("frame and processor handling", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  test("C01-C03 fields inside allowlisted processor frames are not flagged", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-stripe.html"));
    await page.waitForFunction(() => window.__cgReady === true);

    const stripeFrame = await (async () => {
      await expect
        .poll(() =>
          page.frames().some((frame) => frame.url().startsWith("https://js.stripe.com/")),
        )
        .toBe(true);
      return page.frames().find((frame) => frame.url().startsWith("https://js.stripe.com/"));
    })();
    if (!stripeFrame) {
      throw new Error("Stripe frame missing");
    }
    await stripeFrame.locator("#card").fill(PAN_VISA);

    // The frame content sends the value back to the processor origin
    // (postMessage-based flows are out of scope; the frame page itself does
    // not exfiltrate), so only frame-origin assessment is asserted here.
    await expectNoAlert(world.capture, { ruleId: "untrusted-iframe-origin" });
    await page.close();
  });

  test("C04 card entry in an unknown-origin iframe is flagged", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-hidden-iframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    await expectAlert(world.capture, {
      ruleId: "untrusted-iframe-origin",
      severity: "warn",
    });
    await page.close();
  });

  test("C05 cross-origin frame internals stay opaque (documented limit)", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-hidden-iframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);

    // The top-level document cannot enumerate the frame's DOM. The frame's
    // own content script does the field inspection; cross-origin *content*
    // inspection from the top frame is impossible by design.
    const frameAccess = await page.evaluate(() => {
      const frame = document.querySelector('iframe[src*="unknown"]');
      try {
        void (frame as HTMLIFrameElement).contentDocument?.body;
        return "readable";
      } catch {
        return "opaque";
      }
    });
    expect(frameAccess).toBe("opaque");
    await page.close();
  });

  test("C06 known processor frames pass, unknown frame is flagged", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-multiframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    await expectAlert(world.capture, { ruleId: "untrusted-iframe-origin" });

    const entries = await world.capture.read();
    const originSignals = entries.filter((entry) => entry.ruleId === "untrusted-iframe-origin");
    expect(originSignals.length).toBeGreaterThan(0);
    // Only the unknown origin is flagged; stripe/paypal/analytics are not.
    for (const entry of originSignals) {
      expect(entry.destination).not.toBe("https://js.stripe.com");
      expect(entry.destination).not.toBe("https://www.paypal.com");
      expect(entry.destination).not.toBe("https://analytics.localhost");
    }
    await page.close();
  });

  test("C07 analytics frame alongside a top-level PAN field: field tracked, frame not flagged", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-multiframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);

    // The top-level field is registered even with frames present.
    const entries = await world.capture.read();
    await expect
      .poll(async () => (await world.capture.read()).some((entry) => entry.ruleId === "top-level-card-field"))
      .toBe(true);

    const analyticsAlerts = entries.filter(
      (entry) =>
        entry.ruleId === "untrusted-iframe-origin" &&
        entry.destination === "https://analytics.localhost",
    );
    expect(analyticsAlerts).toEqual([]);
    await page.close();
  });

  test("C08 dynamically inserted unknown frame is flagged", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-dynamic-frame.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    await expectAlert(world.capture, {
      ruleId: "untrusted-iframe-origin",
      severity: "warn",
    });
    await page.close();
  });
});
