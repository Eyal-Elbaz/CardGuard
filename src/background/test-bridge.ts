declare const __CARDGUARD_TEST__: boolean;

export interface CardGuardTestEntry {
  ruleId: string;
  severity: "ok" | "warn" | "danger";
  channel: string;
  destination: string | null;
  redactedPan: string | null;
  ts: number;
}

const LOG_KEY = "cardguard-test-logs";
const MAX_LOG_ENTRIES = 500;

async function append(entry: CardGuardTestEntry): Promise<void> {
  const stored = await chrome.storage.session.get(LOG_KEY);
  const value = stored[LOG_KEY];
  const entries = Array.isArray(value) ? value : [];
  entries.push(entry);
  while (entries.length > MAX_LOG_ENTRIES) {
    entries.shift();
  }
  await chrome.storage.session.set({ [LOG_KEY]: entries });
}

/**
 * TEST-ONLY instrumentation. Compiled out of release builds: when the
 * build-time constant `__CARDGUARD_TEST__` is false this function body is
 * dead code and the bundler eliminates it entirely (verified by the CI job
 * `instrumentation-absence`). Entries are visible only to the service
 * worker — never to page scripts — and never contain raw card data (the
 * background holds none; redactedPan exists for contract parity with the
 * harness and stays null).
 */
export function emitTestLog(entries: readonly CardGuardTestEntry[]): void {
  if (!__CARDGUARD_TEST__) {
    return;
  }
  for (const entry of entries) {
    try {
      console.debug(`[CARDGUARD_TEST] ${JSON.stringify(entry)}`);
    } catch {
      // Console may be unavailable; storage remains the source of truth.
    }
    void append(entry).catch(() => undefined);
  }
}
