import { expect, test } from "@playwright/test";
import { expectAlert, expectNoAlert, latencyMs } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";
import { PAN_MC, PAN_VISA, PAN_VISA_ALT } from "./helpers";

/**
 * True-positive-rate suite. Every case declares its expectation; a case is
 * "detected" only when the SW log shows the expected ruleId at the expected
 * severity AND the sink saw the corresponding outbound request.
 */
interface TprCase {
  id: string;
  fixture: string;
  trigger: "click" | "clickTwice" | "dispatch" | "submit" | "pagehide" | "setTimeout5s" | "setTimeout3s";
  ruleId: string;
  severity: "warn" | "danger";
  destination: string;
  pan: string;
  gap?: string;
}

const CASES: TprCase[] = [
  { id: "B01", fixture: "skimmers/t01-query-param.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA },
  { id: "B02", fixture: "skimmers/t02-submit-timing.html", trigger: "submit", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA_ALT },
  { id: "B03", fixture: "skimmers/t03-json-body.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_MC },
  { id: "B04", fixture: "skimmers/t04-form-data.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA },
  { id: "B06", fixture: "skimmers/t06-image-beacon.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA_ALT },
  { id: "B07", fixture: "skimmers/t07-xhr-urlencoded.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_MC },
  { id: "B09", fixture: "skimmers/t09-base64.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA },
  { id: "B10", fixture: "skimmers/t10-hex.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA_ALT },
  { id: "B15", fixture: "skimmers/t15-subdomain.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: `http://cc.${PAN_VISA}.localhost:8080`, pan: PAN_VISA },
  { id: "B16", fixture: "skimmers/t16-blur-correlated.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_MC },
];

const LONG_CASES: TprCase[] = [
  { id: "B08", fixture: "skimmers/t08-delayed.html", trigger: "setTimeout5s", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA },
  { id: "B11", fixture: "skimmers/t11-websocket.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "ws://evil.localhost:8080", pan: PAN_MC },
];

const EVASION_CASES: TprCase[] = [
  // Split-field reconstruction: CardGuard has no multi-input PAN assembly,
  // so the observed (honest) signal is the generic card-like payload warn.
  { id: "F04/T19", fixture: "skimmers/t19-split-base64-delay.html", trigger: "dispatch", ruleId: "cross-origin-card-payload", severity: "warn", destination: "http://evil.localhost:8080", pan: PAN_MC, gap: "split-field PAN pieces (<13 digits) are not correlated into typed-card-egress" },
  { id: "F03/T18", fixture: "skimmers/t18-unicode-eval.html", trigger: "click", ruleId: "typed-card-egress", severity: "danger", destination: "http://evil.localhost:8080", pan: PAN_VISA },
  { id: "F07/T20", fixture: "skimmers/t20-local-storage.html", trigger: "clickTwice", ruleId: "cross-origin-card-payload", severity: "warn", destination: "http://evil.localhost:8080", pan: PAN_MC },
];

async function runCase(
  world: Awaited<ReturnType<typeof getWorld>>,
  testCase: TprCase,
): Promise<number> {
  const page = await world.session.context.newPage();
  await page.goto(fixtureUrl(testCase.fixture, { pan: testCase.pan }));
  const input = page.locator("input[id='card'], input[id^='cc']").first();
  if ((await input.count()) > 0) {
    await input.fill(testCase.pan);
    // Blur so CardGuard's inline badge (which sits below the focused field)
    // cannot sit over the trigger button.
    await input.blur();
  }

  let interactionTs = Date.now();
  switch (testCase.trigger) {
    case "click":
      await page.locator("#go, #stage, #egress").first().click();
      break;
    case "dispatch":
      // Split-field form: the inline badge legitimately sits over the
      // buttons below a narrow field, so dispatch the activation directly.
      await page.evaluate((pan) => {
        for (let index = 0; index < 4; index += 1) {
          document.getElementById(`cc${index + 1}`).value = pan.slice(index * 4, index * 4 + 4);
        }
        document.getElementById("go").dispatchEvent(new Event("click", { bubbles: true }));
      }, testCase.pan);
      break;
    case "clickTwice":
      await page.locator("#stage").click();
      interactionTs = Date.now();
      await page.locator("#egress").click();
      break;
    case "submit":
      interactionTs = Date.now();
      await page.locator("button[type='submit']").first().click();
      break;
    case "pagehide":
      await page.locator("#go").click();
      interactionTs = Date.now();
      await page.evaluate(() => window.location.reload());
      break;
    case "setTimeout5s":
    case "setTimeout3s":
      await page.locator("#go").click();
      interactionTs = Date.now();
      break;
    default:
      throw new Error(`Unhandled trigger ${testCase.trigger}`);
  }

  const entry = await expectAlert(world.capture, {
    ruleId: testCase.ruleId,
    severity: testCase.severity,
    destination: testCase.destination,
  });

  const entries = await world.capture.read();
  const typed = entries.filter((candidate) => candidate.ruleId === testCase.ruleId);
  const best = typed[typed.length - 1];
  const latency = latencyMs(interactionTs, best ?? entry);
  test.info().annotations.push({ type: "latencyMs", description: String(latency) });

  await page.close();
  return latency;
}

test.describe("true positive rate @pr", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  for (const testCase of [...CASES, ...EVASION_CASES]) {
    test(`${testCase.id} detected: ${testCase.ruleId} at ${testCase.severity} @pr`, async () => {
      if (testCase.gap) {
        test.info().annotations.push({ type: "known-gap", description: testCase.gap });
      }
      const world = await getWorld();
      const latency = await runCase(world, testCase);
      expect(latency, `${testCase.id} detection latency`).toBeLessThan(10_000);
    });
  }
});

test.describe("true positive rate (long-running, scheduled)", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  for (const testCase of LONG_CASES) {
    test(`${testCase.id} detected: ${testCase.ruleId} at ${testCase.severity}`, async () => {
      if (testCase.gap) {
        test.info().annotations.push({ type: "known-gap", description: testCase.gap });
      }
      const world = await getWorld();
      const latency = await runCase(world, testCase);
      expect(latency).toBeLessThan(12_000);
    });
  }
});

test.describe("correctly harmless cases @pr", () => {
  test.beforeEach(async () => {
    await resetHarness(await getWorld());
  });

  test("B17 legit WebSocket without PAN produces no alert", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.setContent(`
      <script>
        const socket = new WebSocket("ws://evil.localhost:8080/b17-chat");
        socket.addEventListener("open", () => {
          socket.send("user joined chat");
          socket.close();
          window.__cgSettled = true;
        });
        socket.addEventListener("error", () => { window.__cgSettled = true; });
      </script>`);
    await page.waitForFunction(() => window.__cgSettled === true, undefined, {
      timeout: 10_000,
    });
    await expectNoAlert(world.capture, {});
    await page.close();
  });

  test("B18 dynamic import of a known CDN-like lib produces no alert", async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("negatives/g08-001.html"));
    await page.waitForFunction(() => window.__cgSettled === true, undefined, {
      timeout: 10_000,
    });
    await expectNoAlert(world.capture, {});
    await page.close();
  });
});

test.describe("unsupported capabilities (documented gaps, never counted as passed)", () => {
  test.fixme("B05 pagehide sendBeacon is missed by both observation layers", async () => {
    // Verified empirically: the same beacon sent while the page is alive is
    // fully detected (hook + webRequest); at pagehide the hook report is lost
    // to the unload race and webRequest does not yield an inspectable body —
    // pagehide-timed exfiltration currently evades detection. KNOWN_GAPS.md.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t05-pagehide-beacon.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await page.evaluate(() => window.location.reload());
    await expectAlert(world.capture, {
      ruleId: "cross-origin-card-payload",
      severity: "warn",
      destination: "http://evil.localhost:8080",
    });
    await page.close();
  });

  test.fixme("B12 postMessage to cross-origin iframe with PAN (no postMessage hook)", async () => {
    // Gap: CardGuard does not hook window.postMessage. KNOWN_GAPS.md #1.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t12-post-message.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, { ruleId: "typed-card-egress" });
    await page.close();
  });

  test.fixme("B13 service-worker header exfil (no header inspection / SW-origin observation)", async () => {
    // Gap: webRequest handler inspects bodies only and ignores SW-origin
    // requests. KNOWN_GAPS.md #2.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t13-page.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await page.waitForFunction(() => window.__cgSettled !== undefined, undefined, { timeout: 10_000 });
    await expectAlert(world.capture, { ruleId: "cross-origin-card-payload" });
    await page.close();
  });

  test.fixme("B14 slow-drip one char/sec x16 (no cross-request correlator)", async () => {
    // Gap: no aggregation across sequential single-character requests.
    // KNOWN_GAPS.md #3.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl("skimmers/t14-slow-drip.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await page.waitForFunction(() => window.__cgSettled !== undefined, undefined, { timeout: 20_000 });
    await expectAlert(world.capture, { ruleId: "cross-origin-card-payload" });
    await page.close();
  });

  test.fixme("F01 webdriver-dormant skimmer (detection requires the trigger; webdriver cannot be reliably hidden)", async () => {
    // Gap: the fixture stays dormant when navigator.webdriver is true.
    // KNOWN_GAPS.md #4.
    const world = await getWorld();
    const page = await world.session.context.newPage();
    const isWebdriver = await page.evaluate(() => navigator.webdriver);
    test.info().annotations.push({ type: "navigator.webdriver", description: String(isWebdriver) });
    await page.goto(fixtureUrl("skimmers/t01-query-param.html", { pan: PAN_VISA }));
    await page.locator("#card").fill(PAN_VISA);
    await page.locator("#go").click();
    await expectAlert(world.capture, { ruleId: "typed-card-egress" });
    await page.close();
  });
});
