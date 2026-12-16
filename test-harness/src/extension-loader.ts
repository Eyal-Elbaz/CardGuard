import { resolve } from "node:path";
import type { BrowserContext, Worker } from "@playwright/test";
import { chromium } from "@playwright/test";

export interface ExtensionSession {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  close(): Promise<void>;
}

export function defaultExtensionPath(): string {
  const fromEnv = process.env.CARDGUARD_EXT_PATH;
  if (fromEnv) {
    return resolve(fromEnv);
  }
  return resolve(process.cwd(), "../dist/chrome");
}

const FRAME_PAGE = (extra = ""): string =>
  `<!doctype html><html><body>${extra}</body></html>`;

const CARD_FIELD_PAGE = FRAME_PAGE(
  '<form><label for="card">Card number</label>' +
    '<input id="card" autocomplete="cc-number" inputmode="numeric" maxlength="19" /></form>',
);

/**
 * Fulfills all processor/attacker/analytics frame origins locally so the
 * suite performs zero external DNS or network access. Real processor origins
 * (js.stripe.com, www.paypal.com, …) are served stub pages that imitate the
 * frame content CardGuard observes.
 */
export function routeFrameStubs(context: BrowserContext): void {
  void context.route("https://js.stripe.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: CARD_FIELD_PAGE }),
  );
  void context.route("https://js.braintreegateway.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: CARD_FIELD_PAGE }),
  );
  void context.route("https://checkoutshopper-live.adyen.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: CARD_FIELD_PAGE }),
  );
  void context.route("https://www.paypal.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: FRAME_PAGE('<button type="button">Pay with PayPal</button>'),
    }),
  );
  void context.route("https://unknown.localhost/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: CARD_FIELD_PAGE }),
  );
  void context.route("https://analytics.localhost/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: FRAME_PAGE(
        '<script>fetch("https://analytics.localhost/collect?pageview=1",{mode:"no-cors"});</script>',
      ),
    }),
  );
}

/**
 * Loads the unpacked CardGuard build in Chromium. The extension path must be
 * a test build (CARDGUARD_TEST_BUILD=1) so the gated SW log bridge is present.
 */
export async function launchWithExtension(
  extensionPath: string = defaultExtensionPath(),
): Promise<ExtensionSession> {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      // Every fixture destination resolves to the local servers; no external
      // DNS is ever consulted.
      "--host-resolver-rules=MAP * 127.0.0.1",
    ],
  });

  let worker = context
    .serviceWorkers()
    .find((sw) => sw.url().includes("background.js"));
  if (!worker) {
    worker = await context.waitForEvent("serviceworker", {
      predicate: (sw) => sw.url().includes("background.js"),
      timeout: 15_000,
    });
  }
  const extensionId = new URL(worker.url()).hostname;

  return {
    context,
    worker,
    extensionId,
    close: () => context.close(),
  };
}
