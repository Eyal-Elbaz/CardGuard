import { expect } from "@playwright/test";
import { SwLogCapture, type TestLogEntry } from "../log-bridge";

export interface ExpectedAlert {
  ruleId: string;
  severity: "warn" | "danger";
  channel?: string;
  destination?: string;
}

/** Polls the SW log bridge until an assessment matching `match` appears. */
export async function expectAlert(
  capture: SwLogCapture,
  match: Partial<ExpectedAlert>,
  timeout = 15_000,
): Promise<TestLogEntry> {
  let lastEntries: TestLogEntry[] = [];
  await expect
    .poll(
      async () => {
        lastEntries = await capture.read();
        return lastEntries.some((entry) => matches(entry, match));
      },
      { timeout, message: `No [${JSON.stringify(match)}] assessment in SW logs` },
    )
    .toBe(true);
  const found = lastEntries.find((entry) => matches(entry, match));
  if (!found) {
    throw new Error("Matching entry disappeared before assertion");
  }
  return found;
}

export async function expectNoAlert(
  capture: SwLogCapture,
  match: Partial<ExpectedAlert>,
  settleMs = 1_500,
): Promise<void> {
  const deadline = Date.now() + settleMs;
  while (Date.now() < deadline) {
    const entries = await capture.read();
    const offending = entries.find(
      (entry) =>
        entry.severity !== "ok" &&
        (match.ruleId === undefined || entry.ruleId === match.ruleId) &&
        (match.destination === undefined ||
          entry.destination === match.destination),
    );
    if (offending) {
      throw new Error(
        `Unexpected alert: ${JSON.stringify(offending)} (expected none matching ${JSON.stringify(match)})`,
      );
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
}

function matches(entry: TestLogEntry, match: Partial<ExpectedAlert>): boolean {
  if (match.ruleId !== undefined && entry.ruleId !== match.ruleId) {
    return false;
  }
  if (match.severity !== undefined && entry.severity !== match.severity) {
    return false;
  }
  if (match.channel !== undefined && entry.channel !== match.channel) {
    return false;
  }
  // Network entries carry the request origin; webRequest entries the full
  // URL — prefix matching covers both.
  if (
    match.destination !== undefined &&
    !(entry.destination ?? "").startsWith(match.destination)
  ) {
    return false;
  }
  return entry.severity !== "ok";
}

/** Latency helper: ms between the interaction timestamp and the SW log ts. */
export function latencyMs(interactionTs: number, entry: TestLogEntry): number {
  return Math.max(0, entry.ts - interactionTs);
}
