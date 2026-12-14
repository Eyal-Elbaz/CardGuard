import { test } from "@playwright/test";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";

test("debug D04 flow", async () => {
  test.setTimeout(60_000);
  const world = await getWorld();
  await resetHarness(world);
  const page = await world.session.context.newPage();
  await page.goto(fixtureUrl("pages/checkout-basic.html", { tab: "d04" }));
  await page.waitForFunction(() => window.__cgReady === true);
  await page.waitForTimeout(2_000);
  const entries = await world.capture.read();
  console.log("D04 INITIAL ENTRIES:", JSON.stringify(entries.slice(-10)));
  const tabId = await page.evaluate(() => {
    return document.title;
  });
  console.log("title:", tabId);
  await page.close();
});
