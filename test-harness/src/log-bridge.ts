import type { Worker } from "@playwright/test";

export interface TestLogEntry {
  ruleId: string;
  severity: "ok" | "warn" | "danger";
  channel: string;
  destination: string | null;
  redactedPan: string | null;
  ts: number;
}

const LOG_STORAGE_KEY = "cardguard-test-logs";
export const LOG_PREFIX = "[CARDGUARD_TEST]";

/**
 * Captures the background service worker's gated test telemetry.
 *
 * The extension emits entries two ways, both invisible to page scripts:
 * 1. `chrome.storage.session` under `cardguard-test-logs` (primary, polled
 *    through worker.evaluate on demand — survives SW restarts).
 * 2. `console.debug("[CARDGUARD_TEST] …")` on the worker (best effort; some
 *    Playwright versions do not surface SW console events — the storage path
 *    is authoritative and `instrumentation.spec.ts` documents which fired).
 */
export class SwLogCapture {
  private worker: Worker | null = null;
  private consoleEntries: TestLogEntry[] = [];
  private consoleSeen = false;

  attach(worker: Worker): void {
    this.worker = worker;
    const listener = (message: { text(): string }): void => {
      const text = message.text();
      if (!text.startsWith(LOG_PREFIX)) {
        return;
      }
      this.consoleSeen = true;
      try {
        const entry = JSON.parse(text.slice(LOG_PREFIX.length)) as TestLogEntry;
        this.consoleEntries.push(entry);
      } catch {
        // Malformed entry; storage path remains authoritative.
      }
    };
    // Worker console events are not guaranteed across Playwright versions.
    type MaybeConsoleWorker = Worker & {
      on?: (event: string, listener: (message: { text(): string }) => void) => void;
    };
    const workerWithConsole = worker as MaybeConsoleWorker;
    if (typeof workerWithConsole.on === "function") {
      try {
        workerWithConsole.on("console", listener);
      } catch {
        // Console capture unavailable; storage polling is used instead.
      }
    }
  }

  consoleBridgeObserved(): boolean {
    return this.consoleSeen;
  }

  async read(): Promise<TestLogEntry[]> {
    if (!this.worker) {
      return [...this.consoleEntries];
    }
    try {
      const stored = (await this.worker.evaluate(async (key) => {
        const items = await chrome.storage.session.get(key);
        const value = items[key];
        return Array.isArray(value) ? value : [];
      }, LOG_STORAGE_KEY)) as TestLogEntry[];
      if (stored.length > 0) {
        return stored;
      }
    } catch {
      // Worker suspended; fall back to whatever console captured.
    }
    return [...this.consoleEntries];
  }

  async reset(): Promise<void> {
    this.consoleEntries = [];
    if (!this.worker) {
      return;
    }
    await this.worker.evaluate(async (key) => {
      await chrome.storage.session.set({ [key]: [] });
    }, LOG_STORAGE_KEY);
  }
}
