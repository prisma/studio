import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import { afterAll, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import type { BenchResults } from "../core/format";
import { openBenchDatabase } from "../core/postgres";
import { validateResults } from "../core/validate";
import { parseUiBenchArgs, runUiBench } from "./run";
import { createScenarios } from "./scenarios";

// It builds the package, seeds PostgreSQL and drives Chromium: a heavy local
// suite, like the local target's own test.
const canRun =
  process.env.STUDIO_INCLUDE_HEAVY_LOCAL_TESTS === "1" &&
  isBenchDependencyInstalled("embedded-postgres") &&
  existsSync(chromium.executablePath());

const folders: string[] = [];

/**
 * Every scenario once, at the smallest scale, against the production build
 * of Studio on real PostgreSQL: each reaches the state it checks for and
 * reports its metrics. Timing values are not checked; budgets may be over.
 */
describe.skipIf(!canRun)("pnpm bench:ui on PostgreSQL", () => {
  afterAll(async () => {
    for (const folder of folders) {
      await rm(folder, { force: true, recursive: true });
    }
  });

  it("runs every scenario against the production build and writes valid results without credentials", async () => {
    const out = await mkdtemp(join(tmpdir(), "bench-ui-results-"));
    folders.push(out);
    const lines: string[] = [];
    const secrets: string[] = [];

    const code = await runUiBench(
      parseUiBenchArgs([
        "--scale",
        "0.01",
        "--runs",
        "1",
        "--warmup",
        "0",
        "--out",
        out,
      ]),
      {
        async openDatabase(options) {
          const database = await openBenchDatabase(options);
          secrets.push(...database.secrets);
          return database;
        },
        write: (line) => lines.push(line),
      },
    );
    const [file] = await readdir(out);
    const text = await readFile(join(out, file!), "utf8");
    const results = JSON.parse(text) as BenchResults;
    const failed = results.metrics.filter((metric) => metric.error);

    expect(failed).toEqual([]);
    expect(code).toBe(0);
    expect(validateResults(results).valid).toBe(true);
    expect(new Set(results.metrics.map((metric) => metric.scenario))).toEqual(
      new Set(createScenarios().map((scenario) => scenario.id)),
    );
    // Each scenario's main metric (a time, or the bundle's size) is above 0.
    const empty = createScenarios()
      .map((scenario) => scenario.id)
      .filter(
        (id) =>
          !results.metrics.some(
            (metric) => metric.id === `ui.${id}` && metric.median > 0,
          ),
      );
    expect(empty).toEqual([]);

    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(lines.join("\n")).not.toContain(secret);
      expect(text).not.toContain(secret);
    }
  }, 900_000);
});
