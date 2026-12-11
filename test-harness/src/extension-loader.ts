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
