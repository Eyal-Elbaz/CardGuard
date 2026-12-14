import { expect, test } from "@playwright/test";
import { expectAlert } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";
import { PAN_VISA } from "./helpers";

/**
 * ML ablation: with the Stage-2 toggle off, the heuristic pipeline alone
 * must behave identically (deterministic guarantees preserved). With it on,
 * the model must never suppress a Stage-1 hard-rule alert.
 */

async function setMlEnabled(enabled: boolean): Promise<void> {
  const world = await getWorld();
  await world.session.worker.evaluate(async (value) => {
    const stored = await chrome.storage.local.get("cardguard-settings");
    const settings = stored["cardguard-settings"] ?? {};
    await chrome.storage.local.set({
      "cardguard-settings": { ...settings, mlScoringEnabled: value },
    });
  }, enabled);
}

test.describe("ML ablation", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  test.afterEach(async () => {
    await setMlEnabled(false);
  });

  test("Stage-1 hard rule fires identically with ML off", async () => {
    await setMlEnabled(false);
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, {
      ruleId: "typed-card-egress",
      severity: "danger",
      destination: "http://evil.localhost:8080",
    });
    const entries = await world.capture.read();
    expect(entries.some((entry) => entry.ruleId === "ml-risk")).toBe(false);
    await page.close();
  });

  test("Stage-1 hard rule still fires with ML on (ML never suppresses)", async () => {
    await setMlEnabled(true);
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, {
      ruleId: "typed-card-egress",
      severity: "danger",
      destination: "http://evil.localhost:8080",
    });
    await page.close();
  });
});
