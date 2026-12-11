import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** The only PANs allowed anywhere in the harness. All are public test values. */
export const TEST_PANS = [
  "4111111111111111",
  "4242424242424242",
  "5555555555554444",
] as const;

const SPACED_PANS = TEST_PANS.map((pan) =>
  [
    pan.slice(0, 4),
    pan.slice(4, 8),
    pan.slice(8, 12),
    pan.slice(12),
  ].join(" "),
);

const MASKED = "4111 **** **** 1111";

function replaceAll(value: string, needle: string, replacement: string): string {
  return value.split(needle).join(replacement);
}

/** Replaces any known test PAN with the masked form used in reports/logs. */
export function redactTestPans(value: string): string {
  let output = value;
  for (const pan of TEST_PANS) {
    output = replaceAll(output, pan, MASKED);
  }
  for (const pan of SPACED_PANS) {
    output = replaceAll(output, pan, MASKED);
  }
  return output;
}

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else {
      files.push(full);
    }
  }
  return files;
}

/**
 * Fails the run if any generated report or log file contains a raw test PAN.
 * Fixture sources (which legitimately hold the literals under test) must be
 * excluded via `excludePrefixes`.
 */
export async function assertNoRawPans(
  dirs: string[],
  excludePrefixes: string[] = [],
): Promise<void> {
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      const info = await stat(dir);
      if (!info.isDirectory()) {
        continue;
      }
      files = await walkFiles(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (excludePrefixes.some((prefix) => file.startsWith(prefix))) {
        continue;
      }
      if (file.endsWith(".png") || file.endsWith(".woff2")) {
        continue;
      }
      const content = await readFile(file, "utf8");
      for (const pan of TEST_PANS) {
        const spaced = pan.replace(/(.{4})(?=.{4})/g, "$1 ");
        if (content.includes(pan) || content.includes(spaced)) {
          throw new Error(
            `Raw test PAN found in report/log file: ${file}. Redact before publishing.`,
          );
        }
      }
    }
  }
}
