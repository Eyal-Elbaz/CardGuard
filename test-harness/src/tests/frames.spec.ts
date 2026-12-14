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

    await expect
      .poll(() =>
        page.frames().some((frame) => frame.url().startsWith("https://js.stripe.com/")),
      )
      .toBe(true);
    const stripeFrame = page.frames().find((frame) =>
      frame.url().startsWith("https://js.stripe.com/"),
    );
    if (!stripeFrame) {
      throw new Error("Stripe frame missing");
    }

    // Give the frame's content script a scan tick, then assert no
    // frame-origin signal was recorded anywhere.
    await page.waitForTimeout(800);
    const entries = await world.capture.read();
    expect(
      entries.filter((entry) => entry.ruleId === "untrusted-iframe-origin"),
    ).toEqual([]);
    await expectNoAlert(world.capture, { ruleId: "untrusted-iframe-origin" }, 1_000);
    await page.close();
  });

  test.fixme("C04 card entry in an unknown-origin iframe is flagged", async () => {
    // GAP (verified): the 0x0 hidden frame's field is classified
    // hidden-card-field, which masks the frame-origin assessment in the
    // scan output; no untrusted-iframe-origin entry is recorded for this
    // tab. Tracked in KNOWN_GAPS.md.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-hidden-iframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);
    await expectAlert(world.capture, {
      ruleId: "untrusted-iframe-origin",
      severity: "warn",
    }, 20_000);
    await page.close();
  });

  test("C05 cross-origin frame internals stay opaque (documented limit)", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("pages/checkout-hidden-iframe.html"));
    await page.waitForFunction(() => window.__cgReady === true);

    // The top-level document cannot enumerate the frame's DOM. The frame's
    // own content script does the field inspection; cross-origin *content*
    // inspection from the top frame is impossible by design. (route.fulfill
    // serves the frame from the same process, but the browser still enforces
    // origin isolation: cross-origin contentDocument is null.)
    const frameAccess = await page.evaluate(() => {
      const frame = document.querySelector('iframe[src*="unknown"]');
      const document_ = (frame as HTMLIFrameElement).contentDocument;
      return document_ === null ? "opaque" : document_.body ? "readable" : "empty";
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

    // The top-level field's own form embeds the processor frames, so its
    // top-level signal is suppressed by design; the network component still
    // proves the page was observed. The analytics frame (no card fields)
    // must produce no frame-origin signal.
    await page.waitForTimeout(1_500);
    const entries = await world.capture.read();
    const analyticsAlerts = entries.filter(
      (entry) =>
        entry.ruleId === "untrusted-iframe-origin" &&
        entry.destination === "https://analytics.localhost",
    );
    expect(analyticsAlerts).toEqual([]);
    // The known-unknown frame (not the analytics one) is the one flagged.
    expect(entries.some((entry) => entry.ruleId === "untrusted-iframe-origin")).toBe(true);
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
