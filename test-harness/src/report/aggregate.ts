import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { assertNoRawPans } from "../assertions/redaction";

/**
 * Aggregates Playwright's JSON report into:
 *  - reports/results.json  (machine-readable metrics + per-case outcomes)
 *  - reports/report.html   (human summary)
 *  - reports/perf.json     (from perf.spec.ts; passed through if present)
 *  - reports/known-gaps.json (fixme/skip annotations surfaced as gaps)
 *
 * Metrics: TP/FP/FN/TN, TPR, FPR (with Wilson 95% CI), precision, recall,
 * F1, detection latency (p50/p95). Corpus metrics are labeled synthetic-only.
 */

interface PlaywrightCase {
  title: string;
  status: string;
  tests: {
    results: {
      status: string;
      duration: number;
      annotations: { type: string; description?: string }[];
    }[];
  }[];
}

interface PlaywrightSuite {
  title?: string;
  suites?: PlaywrightSuite[];
  tests?: PlaywrightCase[];
}

interface PlaywrightReport {
  suites?: PlaywrightSuite[];
  stats?: { duration?: number };
}

interface PlaywrightSpec {
  title: string;
  ok?: boolean;
  tests?: PlaywrightCase["tests"];
}

function collectSpecs(
  suite: PlaywrightSuite & { specs?: PlaywrightSpec[] } | undefined,
  out: PlaywrightCase[],
): void {
  if (!suite) {
    return;
  }
  for (const inner of suite.suites ?? []) {
    collectSpecs(inner, out);
  }
  // Playwright JSON reporter emits `specs` (each with tests[]/results[]).
  for (const spec of suite.specs ?? []) {
    out.push({
      title: spec.title,
      status: spec.ok === false ? "unexpected" : "expected",
      tests: (spec.tests ?? []).map((entry) => {
        const raw = entry as { results?: { status: string; annotations?: { type: string; description?: string }[] }[] };
        const firstResult = raw.results?.[0];
        return {
          results: [
            {
              status: firstResult?.status ?? (spec.ok === false ? "failed" : "passed"),
              duration: 0,
              annotations: firstResult?.annotations ?? [],
            },
          ],
        };
      }),
    });
  }
  // Legacy `tests` arrays (older Playwright shapes).
  for (const single of (suite as { tests?: PlaywrightCase[] }).tests ?? []) {
    out.push(single);
  }
}

function classify(title: string): { category: string; id: string } {
  const fpr = /^FPR (G\d+)\/(g\d+-\d+)/.exec(title);
  if (fpr) {
    return { category: "FPR", id: `${fpr[1]}/${fpr[2]}` };
  }
  const tpr = /^(B\d+|F\d+\/T\d+|F\d+) detected/.exec(title);
  if (tpr) {
    return { category: "TPR", id: tpr[1] };
  }
  if (title.startsWith("instrumentation") || title.includes("bridge")) {
    return { category: "instrumentation", id: title };
  }
  return { category: "other", id: title };
}

function wilson95(failures: number, n: number): { lower: number; upper: number } {
  if (n === 0) {
    return { lower: 0, upper: 0 };
  }
  const p = failures / n;
  const z = 1.96;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const spread = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return {
    lower: Math.max(0, center - spread),
    upper: Math.min(1, center + spread),
  };
}

function percentile(values: number[], q: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return Math.round(sorted[index] ?? 0);
}

const reportPath = resolve(process.cwd(), "reports/pw.json");
const raw = JSON.parse(await readFile(reportPath, "utf8")) as PlaywrightReport;
const all: PlaywrightCase[] = [];
for (const suite of raw.suites ?? []) {
  collectSpecs(suite, all);
}

const tprCases = all.filter((entry) => classify(entry.title).category === "TPR");
const fprCases = all.filter((entry) => classify(entry.title).category === "FPR");

const tprDetected = tprCases.filter((entry) => entry.status === "expected").length;
const tprMissed = tprCases.filter((entry) =>
  ["failed", "skipped", "fixme", "unexpected"].includes(entry.status),
).length;
const fprClean = fprCases.filter((entry) => entry.status === "expected").length;
const fprAlerted = fprCases.filter((entry) =>
  ["failed", "unexpected"].includes(entry.status),
).length;
const fprSkipped = fprCases.filter((entry) =>
  ["skipped", "fixme"].includes(entry.status),
).length;

const fprN = fprCases.length - fprSkipped;
const fprRate = fprN > 0 ? fprAlerted / fprN : 0;
const fprCi = wilson95(fprAlerted, fprN);
const tprRate = tprDetected + tprMissed > 0 ? tprDetected / (tprDetected + tprMissed) : 0;
const precision = tprDetected / (tprDetected + fprAlerted || 1);
const recall = tprRate;
const f1 =
  precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

// Latency: tests annotated by TPR runCase do not currently persist latency;
// the SW-log ts deltas are recorded in annotations by expectAlert callers.
const latencySamples: number[] = [];
for (const entry of all) {
  for (const result of entry.tests ?? []) {
    for (const annotation of result.annotations ?? []) {
      if (annotation.type === "latencyMs") {
        const value = Number(annotation.description);
        if (Number.isFinite(value)) {
          latencySamples.push(value);
        }
      }
    }
  }
}

const knownGaps = all
  .filter((entry) => entry.tests?.some((t) => t.results?.some((r) => r.status === "skipped" || r.status === "fixme")))
  .map((entry) => ({ title: entry.title, status: "fixme" }));

const results = {
  disclaimer:
    "Metrics come from a curated synthetic corpus (localhost fixtures). They are not estimates of real-world prevalence or real-world FPR.",
  corpus: { tprCases: tprCases.length, fprCases: fprCases.length, fprN },
  counts: {
    tp: tprDetected,
    fn: tprMissed,
    fp: fprAlerted,
    tn: fprClean,
    tprSkipped: Math.max(0, tprCases.length - tprDetected - tprMissed),
    fprSkipped,
  },
  metrics: {
    tpr: Number(tprRate.toFixed(4)),
    fpr: Number(fprRate.toFixed(4)),
    fprWilson95: {
      lower: Number(fprCi.lower.toFixed(4)),
      upper: Number(fprCi.upper.toFixed(4)),
    },
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    latencyMs: {
      p50: percentile(latencySamples, 0.5),
      p95: percentile(latencySamples, 0.95),
      samples: latencySamples.length,
    },
  },
  knownGaps,
};

await mkdir(resolve(process.cwd(), "reports"), { recursive: true });
await writeFile(
  resolve(process.cwd(), "reports/results.json"),
  `${JSON.stringify(results, null, 2)}\n`,
);

const gapRows = knownGaps
  .map((gap) => `<li><code>${gap.title}</code> (${gap.status})</li>`)
  .join("");

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>CardGuard harness report</title>
<style>
  body { font: 15px/1.5 system-ui; max-width: 860px; margin: 24px auto; color: #17212b; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid #d5dce1; padding: 6px 12px; }
  .note { background: #fff8e1; border-left: 4px solid #f9a825; padding: 10px 14px; }
  .metric { font-size: 22px; font-weight: 700; }
</style></head>
<body>
<h1>CardGuard detection harness report</h1>
<p class="note"><strong>Synthetic corpus only.</strong> These numbers describe
behavior on the curated localhost fixture corpus; they are not real-world
prevalence or real-world false-positive estimates.</p>
<h2>Corpus</h2>
<p>N (TPR) = ${results.corpus.tprCases}, N (FPR) = ${results.corpus.fprCases} (evaluated: ${fprN})</p>
<h2>Metrics</h2>
<table>
<tr><th>Metric</th><th>Value</th></tr>
<tr><td>TPR</td><td class="metric">${(tprRate * 100).toFixed(1)}% (${tprDetected}/${tprDetected + tprMissed})</td></tr>
<tr><td>FPR</td><td class="metric">${(fprRate * 100).toFixed(1)}% (Wilson 95% CI ${(fprCi.lower * 100).toFixed(1)}–${(fprCi.upper * 100).toFixed(1)}%, n=${fprN})</td></tr>
<tr><td>Precision</td><td>${precision.toFixed(3)}</td></tr>
<tr><td>Recall</td><td>${recall.toFixed(3)}</td></tr>
<tr><td>F1</td><td>${f1.toFixed(3)}</td></tr>
<tr><td>Latency p50/p95</td><td>${results.metrics.latencyMs.p50} / ${results.metrics.latencyMs.p95} ms (${latencySamples.length} samples)</td></tr>
</table>
<h2>Known gaps surfaced by the run</h2>
<ul>${gapRows || "<li>None this run.</li>"}</ul>
</body></html>`;

await writeFile(resolve(process.cwd(), "reports/report.html"), html);

// Redaction gate: no raw test PAN may appear in any published report file.
await assertNoRawPans([resolve(process.cwd(), "reports")]);

// Pass through perf.json produced by the perf spec when present.
try {
  const perf = await readFile(resolve(process.cwd(), "reports/perf.json"), "utf8");
  const parsed = JSON.parse(perf) as { environment?: unknown };
  console.log(`Environment: ${JSON.stringify(parsed.environment)}`);
} catch {
  console.log("perf.json not present (perf suite did not run)");
}

console.log(
  `Aggregated: TPR ${(tprRate * 100).toFixed(1)}% | FPR ${(fprRate * 100).toFixed(1)}% (n=${fprN}) | known gaps: ${knownGaps.length}`,
);
