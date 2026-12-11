import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoAlert } from "../assertions/risk-score";
import { fixtureUrl, getWorld, resetHarness } from "./harness-world";

/**
 * False-positive-rate suite over the deterministic negative corpus
 * (G01-G10). Every case is an independent page with its own destination.
 * Reports N and a Wilson 95% CI in the aggregate report (see
 * src/report/aggregate.ts); this suite records per-case outcomes in
 * reports/pw.json.
 *
 * PR path runs every other case (@pr); the scheduled run covers all 350.
 */

interface ManifestCase {
  id: string;
  category: string;
  page: string;
  destination: string;
}

interface CorpusManifest {
  cases: ManifestCase[];
}

const manifest = JSON.parse(
  readFileSync(resolve(process.cwd(), "src/fixtures/negatives/manifest.json"), "utf8"),
) as CorpusManifest;

test.beforeEach(async () => {
  await resetHarness(await getWorld());
});

for (const [index, testCase] of manifest.cases.entries()) {
  const smoke = index % 2 === 0 ? " @pr" : "";

  test(`FPR ${testCase.category}/${testCase.id} is correctly harmless${smoke}`, async () => {
    const world = await getWorld();
    const page = await world.session.context.newPage();
    await page.goto(fixtureUrl(testCase.page));
    await page.waitForFunction(() => window.__cgReady === true, undefined, {
      timeout: 10_000,
    });
    // Alerts from a case's own traffic appear within ~1s of load.
    await expectNoAlert(world.capture, {}, 1_000);
    await page.close();
  });
}

test("corpus manifest is complete @pr", async () => {
  expect(manifest.cases.length).toBeGreaterThanOrEqual(300);
  const categories = new Set(manifest.cases.map((entry) => entry.category));
  expect([...categories].sort()).toEqual([
    "G01", "G02", "G03", "G04", "G05", "G06", "G07", "G08", "G09", "G10",
  ]);
});
