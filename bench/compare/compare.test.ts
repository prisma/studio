import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  compareMetric,
  compareRuns,
  type Comparison,
  DEFAULT_TOLERANCE,
} from "./compare.ts";
import { loadResults, main } from "./main.ts";
import { format, renderMarkdown } from "./markdown.ts";
import { type Metric, parseResultsFile, type ResultsFile } from "./results.ts";

// The baseline fixture is slim like a committed baseline (no samples, and
// details keeps only planNodeTypes); the current fixture is a full results file.
const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
const baselineDir = join(fixtures, "baseline");
const currentDir = join(fixtures, "current");
const committedBaselines = fileURLToPath(
  new URL("../baselines", import.meta.url),
);
const [baseline] = loadResults(baselineDir) as [ResultsFile];
const tolerance = { relative: 0.2, absolute: 5 };

function variant(changes: Partial<ResultsFile>): ResultsFile {
  return structuredClone({ ...baseline, ...changes });
}

/** A copy of the baseline fixture as if it had run on a laptop. */
function local(
  changes: Partial<ResultsFile["environment"]> = {},
  file: ResultsFile = baseline,
): ResultsFile {
  const copy = structuredClone(file);
  copy.environment = { ...copy.environment, ci: false, ...changes };
  return copy;
}

function metric(changes: Partial<Metric>): Metric {
  return {
    id: "m",
    scenario: "s",
    unit: "ms",
    kind: "timing",
    median: 100,
    p95: 120,
    ...changes,
  };
}

function statuses(comparison: Comparison) {
  return Object.fromEntries(
    comparison.suites.flatMap((s) => s.metrics.map((m) => [m.id, m.status])),
  );
}

describe("compareMetric", () => {
  it.each([
    ["within 20 %", 100, 119, "unchanged"],
    ["past 20 % and 5 ms", 100, 121, "regression"],
    ["20 % faster", 100, 79, "improvement"],
    ["10x on a tiny number, under the 5 ms floor", 0.4, 4, "unchanged"],
    ["past the floor on a small number", 2, 8, "regression"],
  ])("timing %s", (_, before, after, expected) => {
    const result = compareMetric(
      metric({ median: before }),
      metric({ median: after }),
      tolerance,
    );
    expect(result.status).toBe(expected);
  });

  // Improvements mirror regressions: faster by the same factor, not by the
  // same share of the baseline, which past 100 % no time could reach.
  it.each([
    ["2.5 times slower", 100, 250, "regression"],
    ["2.3 times slower", 100, 230, "unchanged"],
    ["2.5 times faster", 100, 40, "improvement"],
    ["2.3 times faster", 100, 43.5, "unchanged"],
    ["5 times faster and 8 ms", 10, 2, "improvement"],
    ["6 times faster but only 5 ms", 6, 1, "unchanged"],
  ])("timing %s at the default tolerance", (_, before, after, expected) => {
    const result = compareMetric(
      metric({ median: before }),
      metric({ median: after }),
      DEFAULT_TOLERANCE,
    );
    expect(result.status).toBe(expected);
  });

  it("reports how much faster a timing could get and stay unchanged", () => {
    const result = compareMetric(
      metric({ median: 120 }),
      metric({ median: 40 }),
      DEFAULT_TOLERANCE,
    );
    expect(result).toMatchObject({ status: "improvement", delta: -80 });
    expect(result.allowed).toBeCloseTo(70, 9);
  });

  it.each([
    [25, 26, "changed"],
    [25, 24, "changed"],
    [25, 25, "unchanged"],
  ])(
    "deterministic %d -> %d is %s, in either direction and with no tolerance",
    (before, after, expected) => {
      const kind = "deterministic";
      const result = compareMetric(
        metric({ kind, unit: "count", median: before }),
        metric({ kind, unit: "count", median: after }),
        tolerance,
      );
      expect(result).toMatchObject({ status: expected, allowed: 0 });
    },
  );

  it("never compares a failed scenario's numbers", () => {
    const failed = metric({ median: 1, error: "statement timeout" });
    expect(compareMetric(metric({}), failed, tolerance)).toMatchObject({
      status: "failed",
      current: null,
      error: "statement timeout",
    });
    expect(compareMetric(failed, metric({}), tolerance)).toMatchObject({
      status: "new",
      baseline: null,
    });
  });

  it.each([
    ["unit", { unit: "count" }, { unit: "bytes" }],
    ["kind", { kind: "timing" }, { kind: "deterministic" }],
  ] as const)("marks a metric whose %s changed as incomparable", (_, a, b) => {
    const result = compareMetric(metric(a), metric(b), tolerance);
    expect(result.status).toBe("incomparable");
  });

  describe("query plans", () => {
    const plan = (planNodeTypes: string[], changes: Partial<Metric> = {}) =>
      metric({ details: { planNodeTypes }, ...changes });

    it("flags different plan node types and keeps the timing's own status", () => {
      const result = compareMetric(
        plan(["Index Scan", "Limit"]),
        plan(["Limit", "Seq Scan"], { median: 200 }),
        tolerance,
      );
      expect(result).toMatchObject({
        status: "regression",
        plan: {
          baseline: ["Index Scan", "Limit"],
          current: ["Limit", "Seq Scan"],
          changed: true,
        },
      });
    });

    it("does not flag the same plan node types", () => {
      const result = compareMetric(plan(["Limit"]), plan(["Limit"]), tolerance);
      expect(result).toMatchObject({
        status: "unchanged",
        plan: { changed: false },
      });
    });

    it.each([
      ["no longer recorded", plan(["Limit"]), metric({})],
      ["recorded for the first time", metric({}), plan(["Limit"])],
    ])("flags a plan that is %s", (_, before, after) => {
      const result = compareMetric(before, after, tolerance);
      expect(result.plan?.changed).toBe(true);
    });

    it("compares no plan when neither run recorded one or the scenario failed", () => {
      expect(compareMetric(metric({}), metric({}), tolerance).plan).toBe(
        undefined,
      );
      const failed = plan(["Seq Scan"], { error: "statement timeout" });
      expect(
        compareMetric(plan(["Limit"]), failed, tolerance).plan,
      ).toBeUndefined();
    });
  });
});

describe("compareRuns", () => {
  it("flags the slowed-down fixture and nothing within tolerance", () => {
    const comparison = compareRuns([baseline], loadResults(currentDir));
    expect(statuses(comparison)).toEqual({
      "data.page.first": "regression",
      "data.page.deep": "unchanged",
      "data.sidebar.introspect": "unchanged",
      "data.page.first.rows": "unchanged",
      "data.page.first.bytes": "unchanged",
    });
    expect(comparison.suites[0]?.warnings).toEqual([]);
    expect(comparison.counts["plan-changed"]).toBe(0);
    expect(comparison.suites[0]?.metrics[0]?.plan).toEqual({
      baseline: ["Index Scan", "Limit"],
      current: ["Index Scan", "Limit"],
      changed: false,
    });
  });

  it("counts plan changes per suite and in total", () => {
    const current = variant({
      metrics: baseline.metrics.map((m) =>
        m.id === "data.page.deep"
          ? { ...m, details: { planNodeTypes: ["Index Scan", "Limit"] } }
          : m,
      ),
    });
    const comparison = compareRuns([baseline], [current]);
    expect(comparison.counts["plan-changed"]).toBe(1);
    expect(comparison.suites[0]?.counts["plan-changed"]).toBe(1);
    expect(statuses(comparison)["data.page.deep"]).toBe("unchanged");
  });

  it("reports new and missing metrics", () => {
    const current = variant({
      metrics: [metric({ id: "data.new" }), ...baseline.metrics.slice(1)],
    });
    const result = statuses(compareRuns([baseline], [current]));
    expect(result["data.new"]).toBe("new");
    expect(result["data.page.first"]).toBe("missing");
  });

  it.each([
    [
      "a local baseline with CI results",
      local(),
      baseline,
      /recorded locally and the current results on CI/,
    ],
    [
      "CI results as the baseline for a local run",
      baseline,
      local(),
      /recorded on CI and the current results locally/,
    ],
  ])("refuses %s", (_, before, after, message) => {
    expect(() => compareRuns([before], [after])).toThrow(message);
  });

  it("compares two local runs from the same machine and labels them local", () => {
    const slower = local({}, loadResults(currentDir)[0]);
    const comparison = compareRuns([local()], [slower]);
    expect(comparison.suites[0]?.mode).toBe("local");
    expect(statuses(comparison)["data.page.first"]).toBe("regression");
    expect(comparison.suites[0]?.warnings).toEqual([]);
    const markdown = renderMarkdown(comparison);
    expect(markdown).toMatch(
      /^## Local benchmark comparison \(same machine, not CI\)\n/,
    );
    expect(markdown).toContain(
      "Local comparison: both runs come from the same machine (Linux 6.11, AMD EPYC 7763 64-Core Processor x4, 16000 MB, PostgreSQL 17.7), not from CI.",
    );
    expect(markdown).not.toContain("Nothing flagged here fails this job.");
  });

  it.each([
    ["OS", "OS", { os: "Darwin 27.2.0 arm64" }],
    ["CPU model", "CPU", { cpuModel: "Apple M1" }],
    ["CPU count", "CPU", { cpuCount: 8 }],
    ["memory", "Memory", { memoryMb: 8000 }],
    ["PostgreSQL version", "PostgreSQL", { postgres: "17.12" }],
  ])("refuses two local runs whose %s differs", (_, what, changes) => {
    expect(() => compareRuns([local()], [local(changes)])).toThrow(
      new RegExp(
        `both local but come from different environments: ${what} differs`,
      ),
    );
  });

  it("refuses two local runs whose browser differs", () => {
    const before = local({ browser: "Chromium 148.0.7778.5" });
    const after = local({ browser: "Chromium 149.0.7827.2" });
    expect(() => compareRuns([before], [after])).toThrow(
      /both local but come from different environments: Browser differs: baseline Chromium 148\.0\.7778\.5, current Chromium 149\.0\.7827\.2\./,
    );
  });

  it("labels CI comparisons as CI", () => {
    const comparison = compareRuns([baseline], loadResults(currentDir));
    expect(comparison.suites[0]?.mode).toBe("ci");
    expect(renderMarkdown(comparison)).toMatch(
      /^## Benchmark comparison \(report only\)\n/,
    );
  });

  it("finds only CI results among the committed baselines", () => {
    const local = loadResults(committedBaselines)
      .filter((file) => !file.environment.ci)
      .map((file) => `${file.suite} baseline is local`);
    expect(local).toEqual([]);
  });

  it("warns when the setup of two CI runs differs", () => {
    const current = variant({
      datasets: [{ name: "example", rows: 1_000 }],
      target: { kind: "console", label: "Console" },
      config: { warmupRuns: 2, measuredRuns: 3 },
    });
    current.environment.cpuModel = "Apple M1";
    current.environment.postgres = "18.1";
    const [suite] = compareRuns([baseline], [current]).suites;
    expect(suite?.warnings).toEqual([
      "Dataset differs: baseline example (100000 rows), current example (1000 rows).",
      "Target differs: baseline local:PostgreSQL service container, current console:Console.",
      "CPU differs: baseline AMD EPYC 7763 64-Core Processor x4, current Apple M1 x4.",
      "PostgreSQL differs: baseline 17.7, current 18.1.",
      "Measured runs differs: baseline 5, current 3.",
    ]);
  });

  it("warns when a dataset's table count or source differs between two CI runs", () => {
    const dataset = {
      name: "tables1500",
      rows: 10,
      tables: 1_500,
      scale: 0.01,
      source: "1,500 tables",
    };
    const before = variant({ datasets: [dataset] });
    expect(
      compareRuns(
        [variant({ datasets: [{ ...dataset, tables: 1 }] })],
        [before],
      ).suites[0]?.current.dataset,
    ).toBe("tables1500 (10 rows, 1500 tables, scale 0.01)");
    expect(
      compareRuns(
        [before],
        [variant({ datasets: [{ ...dataset, tables: 1 }] })],
      ).suites[0]?.current.dataset,
    ).toBe("tables1500 (10 rows, 1 table, scale 0.01)");
    const after = variant({
      datasets: [{ ...dataset, tables: 1_200, source: "1,200 tables" }],
    });
    expect(compareRuns([before], [before]).suites[0]?.warnings).toEqual([]);
    expect(compareRuns([before], [after]).suites[0]?.warnings).toEqual([
      "Dataset differs: baseline tables1500 (10 rows, 1500 tables, scale 0.01), current tables1500 (10 rows, 1200 tables, scale 0.01).",
      "Dataset source differs: baseline tables1500: 1,500 tables, current tables1500: 1,200 tables.",
    ]);
  });

  it("warns when the browser of two CI runs differs", () => {
    const before = variant({});
    before.environment.browser = "Chromium 148.0.7778.5";
    const after = variant({});
    after.environment.browser = "Chromium 149.0.7827.2";
    const [suite] = compareRuns([before], [after]).suites;
    expect(suite?.warnings).toEqual([
      "Browser differs: baseline Chromium 148.0.7778.5, current Chromium 149.0.7827.2.",
    ]);
  });

  it("treats a suite without a baseline as new and notes a baseline suite that did not run", () => {
    const ui = variant({ suite: "ui" });
    const comparison = compareRuns([ui], [baseline]);
    expect(comparison.counts.new).toBe(baseline.metrics.length);
    expect(comparison.suites[0]?.warnings[0]).toMatch(
      /No baseline for suite "data"/,
    );
    expect(comparison.notes).toEqual([
      'Suite "ui" has a baseline but did not run.',
    ]);
  });

  it.each([
    ["newest first", true],
    ["oldest first, as a folder sorted by name lists them", false],
  ])("uses the newest file per suite, %s", (_, newestFirst) => {
    // Without milliseconds this sorts after the newer time as a string.
    const older = variant({ startedAt: "2026-12-15T10:00:00Z", metrics: [] });
    const newer = variant({ startedAt: "2026-12-15T10:00:00.500Z" });
    const files = newestFirst ? [newer, older] : [older, newer];
    const comparison = compareRuns([baseline], files);
    expect(comparison.counts.unchanged).toBe(baseline.metrics.length);
    expect(comparison.notes).toEqual([
      'Ignored an older current file for suite "data" (started 2026-12-15T10:00:00Z).',
    ]);
  });
});

describe("parseResultsFile", () => {
  const raw = () =>
    JSON.parse(readFileSync(join(baselineDir, "data.json"), "utf8")) as {
      schemaVersion: number;
      suite: string;
      environment: Record<string, unknown>;
      metrics: Record<string, unknown>[];
      datasets: Record<string, unknown>[];
    };

  it.each<[string, (file: ReturnType<typeof raw>) => void, RegExp]>([
    [
      "schema version 2",
      (f) => (f.schemaVersion = 2),
      /schemaVersion must be 1/,
    ],
    [
      "no environment.ci",
      (f) => delete f.environment.ci,
      /environment.ci must be a boolean/,
    ],
    [
      "no environment.os",
      (f) => delete f.environment.os,
      /environment.os must be a string/,
    ],
    [
      "unit seconds",
      (f) => (f.metrics[0]!.unit = "s"),
      /metrics\[0\].unit must be ms \| bytes \| count \| percent/,
    ],
    [
      "a NaN median",
      (f) => (f.metrics[1]!.median = "NaN"),
      /metrics\[1\].median must be a number/,
    ],
    [
      "a duplicate id",
      (f) => (f.metrics[1]!.id = f.metrics[0]!.id),
      /duplicate "data.page.first"/,
    ],
    [
      "a suite that is a path",
      (f) => (f.suite = "../data"),
      /suite must be lowercase a-z, 0-9 and single hyphens/,
    ],
    [
      "a browser that isn't a string",
      (f) => (f.environment.browser = 149),
      /environment.browser must be a string/,
    ],
    [
      "plan node types that are not strings",
      (f) => (f.metrics[0]!.details = { planNodeTypes: ["Limit", 3] }),
      /metrics\[0\].details.planNodeTypes must be an array of strings/,
    ],
  ])("rejects %s", (_, mutate, message) => {
    const file = raw();
    mutate(file);
    expect(() => parseResultsFile(file, "x.json")).toThrow(message);
  });

  it("keeps a metric in percent, such as a browser run's share of slow frames", () => {
    const file = raw();
    Object.assign(file.metrics[0]!, { unit: "percent", median: 12.5, p95: 20 });
    expect(parseResultsFile(file, "x.json").metrics[0]).toMatchObject({
      unit: "percent",
      median: 12.5,
    });
  });

  it("keeps each dataset's table count and source", () => {
    const file = raw();
    file.datasets = [
      {
        name: "tables1500",
        rows: 10,
        tables: 1_500,
        scale: 0.01,
        source: "Studio stress set: 1,500 tables in their own database",
      },
    ];
    expect(parseResultsFile(file, "x.json").datasets).toEqual(file.datasets);
  });

  it("keeps the browser a ui results file ran in", () => {
    const file = raw();
    file.environment.browser = "Chromium 149.0.7827.2";
    expect(parseResultsFile(file, "x.json").environment.browser).toBe(
      "Chromium 149.0.7827.2",
    );
  });

  it("keeps only plan node types from details, sorted and without duplicates", () => {
    const file = raw();
    file.metrics[0]!.details = {
      planNodeTypes: ["Limit", "Index Scan", "Limit"],
      plans: [{ Plan: { "Node Type": "Limit" } }],
    };
    expect(parseResultsFile(file, "x.json").metrics[0]?.details).toEqual({
      planNodeTypes: ["Index Scan", "Limit"],
    });
    expect(parseResultsFile(file, "x.json").metrics[2]).not.toHaveProperty(
      "details",
    );
  });
});

describe("default tolerance", () => {
  // Measured on CI: the same commit took up to about 2.4 times as long on one
  // runner as on another, so a lower default flags unchanged code.
  it.each([
    ["2.3x, within 140 %", 30, 69, "unchanged"],
    ["2.5x, past 140 % and 7 ms", 30, 75, "regression"],
    ["4.4x on a small number, under the 7 ms floor", 2, 8.8, "unchanged"],
  ])("%s", (_name, before, after, status) => {
    const run = (median: number) =>
      variant({ metrics: [metric({ id: "data.m", median, p95: median })] });
    expect(statuses(compareRuns([run(before)], [run(after)]))).toEqual({
      "data.m": status,
    });
  });

  // Medians of unchanged code on CI runners of different speeds, from pushes to
  // main, and the smallest round change past each metric's own tolerance.
  const browser = (id: string, median: number, unit: "ms" | "percent") =>
    variant({
      suite: "ui",
      metrics: [metric({ id, median, p95: median, unit })],
    });
  it.each([
    ["ui.grid.row-click.r25.tbt", "ms", 39, 0, "unchanged"],
    ["ui.page.next.r25.tbt", "ms", 28, 173, "unchanged"],
    ["ui.page.next.r25.tbt", "ms", 28, 230, "regression"],
    ["ui.grid.row-click.r100.tbt", "ms", 160, 464, "unchanged"],
    ["ui.grid.row-click.r100.tbt", "ms", 160, 490, "regression"],
    ["ui.grid.arrow-keys.r25.max-long-task", "ms", 0, 77, "unchanged"],
    ["ui.grid.arrow-keys.r25.max-long-task", "ms", 0, 110, "regression"],
    ["ui.grid.scroll-y.slow-frames", "percent", 0.7, 34.8, "unchanged"],
    ["ui.grid.scroll-y.slow-frames", "percent", 34.8, 75, "regression"],
    ["ui.grid.scroll-y.slow-frames", "percent", 72, 31, "improvement"],
    ["ui.page.next.r25", "ms", 28, 173, "regression"],
  ] as const)("%s in %s: %d to %d is %s", (id, unit, before, after, status) => {
    const comparison = compareRuns(
      [browser(id, before, unit)],
      [browser(id, after, unit)],
    );
    expect(statuses(comparison)).toEqual({ [id]: status });
  });

  it("applies a tolerance that was asked for to every metric", () => {
    const id = "ui.page.next.r25.tbt";
    const comparison = compareRuns(
      [browser(id, 28, "ms")],
      [browser(id, 60, "ms")],
      { relative: 0.2, absolute: 7 },
    );
    expect(statuses(comparison)).toEqual({ [id]: "regression" });
    const markdown = renderMarkdown(comparison);
    expect(markdown).toContain("and moves by more than 7 ms, because");
    expect(markdown).not.toContain("more room");
  });

  it("states a tolerance that was asked for in points for a percent", () => {
    const id = "ui.grid.scroll-y.slow-frames";
    const comparison = compareRuns(
      [browser(id, 10, "percent")],
      [browser(id, 25, "percent")],
      { relative: 0.2, absolute: 5 },
    );
    expect(statuses(comparison)).toEqual({ [id]: "regression" });
    expect(renderMarkdown(comparison)).toContain(
      "and moves by more than 5 ms (5 percentage points for a percent)",
    );
  });
});

describe("renderMarkdown", () => {
  it("states the tolerance of the metrics that have their own", () => {
    const file = variant({
      suite: "ui",
      metrics: [
        metric({ id: "ui.a.tbt" }),
        metric({ id: "ui.a.max-long-task" }),
        metric({ id: "ui.a.slow-frames", unit: "percent" }),
      ],
    });
    expect(renderMarkdown(compareRuns([file], [file]))).toContain(
      "Some timings vary more between runners and get more room: total blocking time 3× and 200 ms, the longest task 2.4× and 100 ms, a percent 40 percentage points.",
    );
    expect(renderMarkdown(compareRuns([baseline], [baseline]))).not.toContain(
      "more room",
    );
  });

  it("says on CI that plans and deterministic metrics are the main signal", () => {
    const markdown = renderMarkdown(compareRuns([baseline], [baseline]));
    expect(markdown).toContain(
      "Nothing flagged here fails this job. Plan changes and deterministic changes are the main signal.",
    );
    expect(markdown).toContain(
      "Timings are lower-is-better and only a rough check: one is flagged when its median is more than 2.4× the baseline's or less than 1/2.4 of it (a tolerance of 140 %), and moves by more than 7 ms, because the same code can take about twice as long on another CI runner.",
    );
  });

  it("names the CPU each run used", () => {
    const markdown = renderMarkdown(compareRuns([baseline], [baseline]));
    expect(markdown).toContain(
      "Baseline: 1111111 on github\\_actions (AMD EPYC 7763 64-Core Processor x4)",
    );
  });

  it("states the tolerance it used", () => {
    const comparison = compareRuns([baseline], [baseline], {
      relative: 0.07,
      absolute: 2,
    });
    expect(renderMarkdown(comparison)).toContain(
      "more than 1.07× the baseline's or less than 1/1.07 of it (a tolerance of 7 %), and moves by more than 2 ms",
    );
  });

  it("shows a small tolerance as the comparison uses it", () => {
    const comparison = compareRuns([baseline], [baseline], {
      relative: 0.001,
      absolute: 2,
    });
    expect(renderMarkdown(comparison)).toContain(
      "more than 1.001× the baseline's or less than 1/1.001 of it (a tolerance of 0.1 %)",
    );
  });

  it("formats each median in its own run's unit", () => {
    const current = variant({});
    current.metrics = current.metrics.map((m) =>
      m.id === "data.page.first.rows"
        ? { ...m, unit: "bytes", median: 3_000, p95: 3_000 }
        : m,
    );
    const markdown = renderMarkdown(compareRuns([baseline], [current]));
    expect(markdown).toMatch(
      /\| data\.page\.first\.rows: [^|]* \| 25 \| 3 kB \|/,
    );
  });

  it("shows how a percent changed in percentage points", () => {
    const share = (median: number): ResultsFile => {
      const file = variant({});
      file.metrics = file.metrics.map((m) =>
        m.id === "data.page.first"
          ? { ...m, unit: "percent", median, p95: median }
          : m,
      );
      return file;
    };
    const markdown = renderMarkdown(compareRuns([share(10)], [share(25)]));
    expect(markdown).toMatch(
      /\| data\.page\.first: [^|]* \| 10 % \| 25 % \| \+15 points \(\+150 %\) \| 25 % \|/,
    );
  });

  it("lists flagged metrics first and formats units", () => {
    const markdown = renderMarkdown(
      compareRuns([baseline], loadResults(currentDir)),
    );
    expect(markdown).toContain(
      "**1 possible regression, 0 deterministic changes, 0 plan changes, 0 failed, 0 missing, 0 incomparable**; 0 improvements, 0 new, 4 unchanged.",
    );
    const flagged = markdown.split("<details>")[0];
    expect(flagged).toContain(
      "| ▲ regression | data.page.first: First page, 25 rows | 12.4 ms | 112.9 ms | +100.5 ms (+810 %) | 115 ms |",
    );
    expect(flagged).not.toContain("data.page.deep");
    expect(markdown).toContain("| 18.2 kB | 18.2 kB | ±0 B (±0 %) |");
  });

  it("labels a deterministic change as changed, not as better or worse", () => {
    const current = variant({
      metrics: baseline.metrics.map((m) =>
        m.id === "data.page.first.rows" ? { ...m, median: 24 } : m,
      ),
    });
    const markdown = renderMarkdown(compareRuns([baseline], [current]));
    expect(markdown).toContain(
      "| ≠ changed | data.page.first.rows: First page, 25 rows | 25 | 24 | −1 (−4 %) | 25 |",
    );
  });

  it("lists changed query plans before the full table", () => {
    const current = variant({
      metrics: baseline.metrics.map((m) =>
        m.id === "data.page.first"
          ? { ...m, details: { planNodeTypes: ["Limit", "Seq|Scan"] } }
          : m.id === "data.page.deep"
            ? { ...m, details: undefined }
            : m,
      ),
    });
    const markdown = renderMarkdown(compareRuns([baseline], [current]));
    const flagged = markdown.split("<details>")[0];
    expect(markdown).toContain("2 plan changes");
    expect(flagged).toContain(
      "| data.page.first: First page, 25 rows | Index Scan, Limit | Limit, Seq\\|Scan | +Seq\\|Scan, −Index Scan |",
    );
    expect(flagged).toContain(
      "| data.page.deep: Page 2,000, 25 rows | Limit, Seq Scan | none recorded | −Limit, −Seq Scan |",
    );
  });

  it("keeps a -dirty commit visible and skips the flagged table without a baseline", () => {
    const current = variant({
      studio: { version: "0.38.0", commit: "2222222bbbbbbb-dirty" },
    });
    const markdown = renderMarkdown(compareRuns([], [current]));
    expect(markdown).toContain("Current: 2222222-dirty on github\\_actions");
    expect(markdown.split("<details>")[0]).not.toContain("| new |");
  });

  it("keeps text from the results from breaking the table or adding markup", () => {
    const current = variant({
      metrics: [metric({ id: "a|b", scenario: "<img src=x>\n**bold**" })],
    });
    const markdown = renderMarkdown(compareRuns([baseline], [current]));
    expect(markdown).toContain("a\\|b: \\<img src=x\\> \\*\\*bold\\*\\*");
  });

  it.each([
    [999, "bytes", "999 B"],
    [3_800_000, "bytes", "3.8 MB"],
    [12.345, "ms", "12.3 ms"],
    [0.04, "ms", "0.04 ms"],
    [25, "count", "25"],
    [12.5, "percent", "12.5 %"],
  ] as const)("formats %d %s as %s", (value, unit, expected) => {
    expect(format(value, unit)).toBe(expected);
  });
});

describe("bench:compare", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function run(argv: string[], env: Record<string, string> = {}) {
    let stdout = "";
    let stderr = "";
    const code = main(argv, {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      env,
    });
    return { code, stdout, stderr };
  }

  it("exits 0 when it flags a regression, writes both outputs and warns on GitHub", () => {
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const args = ["--baseline", baselineDir, "--current", currentDir];
    const out = [
      "--markdown",
      join(dir, "out/summary.md"),
      "--json",
      join(dir, "out/diff.json"),
    ];
    const result = run([...args, ...out], { GITHUB_ACTIONS: "true" });

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(
      "::warning title=Benchmark::1 possible regression against the baseline. See the job summary.",
    );
    expect(readFileSync(join(dir, "out/summary.md"), "utf8")).toContain(
      "1 possible regression",
    );
    const diff = JSON.parse(
      readFileSync(join(dir, "out/diff.json"), "utf8"),
    ) as Comparison;
    expect(diff.counts.regression).toBe(1);
  });

  it("warns on GitHub about failed and missing scenarios, not only regressions", () => {
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const current = variant({
      metrics: baseline.metrics
        .filter((m) => m.id !== "data.sidebar.introspect")
        .map((m) =>
          m.id === "data.page.deep" ? { ...m, error: "statement timeout" } : m,
        ),
    });
    writeFileSync(join(dir, "data.json"), JSON.stringify(current));
    const args = ["--baseline", baselineDir, "--current", dir];

    expect(run(args, { GITHUB_ACTIONS: "true" }).stdout).toContain(
      "::warning title=Benchmark::1 failed, 1 missing against the baseline. See the job summary.",
    );
    expect(run(args).stdout).not.toContain("::warning");
  });

  it("warns on GitHub about a changed query plan", () => {
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const file = JSON.parse(
      readFileSync(join(baselineDir, "data.json"), "utf8"),
    ) as { metrics: { details?: unknown }[] };
    file.metrics[0]!.details = { planNodeTypes: ["Limit", "Seq Scan"] };
    writeFileSync(join(dir, "data.json"), JSON.stringify(file));
    const args = ["--baseline", baselineDir, "--current", dir];

    expect(run(args, { GITHUB_ACTIONS: "true" }).stdout).toContain(
      "::warning title=Benchmark::1 plan change against the baseline. See the job summary.",
    );
  });

  it("keeps an error about a results file on one line", () => {
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const id = "data.a\n::warning title=Injected::x";
    const current = variant({ metrics: [metric({ id }), metric({ id })] });
    writeFileSync(join(dir, "data.json"), JSON.stringify(current));
    const { code, stderr } = run(["--baseline", baselineDir, "--current", dir]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/^bench:compare: .*duplicate/);
    expect(stderr.trimEnd().split("\n")).toHaveLength(1);
  });

  it("exits 1 with the reason when it can't compare", () => {
    expect(run(["--baseline", baselineDir])).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Usage: pnpm bench:compare") as string,
    });
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    writeFileSync(join(dir, "broken.json"), "{");
    expect(run(["--baseline", baselineDir, "--current", dir]).stderr).toMatch(
      /broken.json: not valid JSON/,
    );
    expect(
      run([
        "--baseline",
        baselineDir,
        "--current",
        currentDir,
        "--relative",
        "abc",
      ]).stderr,
    ).toMatch(/must be a number of 0 or more/);
  });

  describe("--main-run", () => {
    const commit = "34c5067cd6ac975b7d6df1aeec50928ec585d96d";
    const ui = (changes: Partial<ResultsFile> = {}) =>
      variant({
        suite: "ui",
        studio: { version: "0.38.0", commit },
        metrics: [metric({ id: "ui.open", median: 100 })],
        ...changes,
      });
    const mainRun = {
      id: 51098436916,
      event: "push",
      head_branch: "main",
      head_sha: commit,
      conclusion: "success",
      path: ".github/workflows/bench.yml",
      repository: "prisma/studio",
      head_repository: "prisma/studio",
    };
    const local = ui();
    local.environment.ci = false;

    /** Compares a data and a slower ui file, with these files from main. */
    function compareWith(
      files: Record<string, unknown>,
      extra: string[] = [],
      committed: ResultsFile = baseline,
    ) {
      dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
      const before = join(dir, "baseline.json");
      writeFileSync(before, JSON.stringify(committed));
      for (const folder of ["current", "main-run"])
        mkdirSync(join(dir, folder));
      const slower = ui({ metrics: [metric({ id: "ui.open", median: 300 })] });
      writeFileSync(join(dir, "current/ui.json"), JSON.stringify(slower));
      writeFileSync(join(dir, "current/data.json"), JSON.stringify(baseline));
      for (const [name, content] of Object.entries(files)) {
        const text =
          typeof content === "string" ? content : JSON.stringify(content);
        writeFileSync(join(dir, "main-run", name), text);
      }
      return run([
        ...["--baseline", before, "--current", join(dir, "current")],
        ...["--main-run", join(dir, "main-run"), ...extra],
      ]);
    }

    it("compares the ui suite with it and names the run and its commit", () => {
      const result = compareWith({ "run.json": mainRun, "ui.json": ui() }, [
        "--base-commit",
        commit,
      ]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toContain("**1 possible regression, ");
      expect(result.stdout).toMatch(/0 new, 5 unchanged\.\n/);
      expect(result.stdout).toContain(
        "> The ui baseline is main run 51098436916, commit 34c5067: https://github.com/prisma/studio/actions/runs/51098436916\n",
      );
    });

    it("puts the note above the suites, and uses no other ui baseline", () => {
      const newer = ui({ startedAt: "2027-01-01T00:00:00.000Z" });
      newer.metrics[0]!.median = 300;
      const files = { "run.json": mainRun, "ui.json": ui() };
      const { stdout } = compareWith(files, [], newer);
      expect(stdout).toContain("**1 possible regression, ");
      expect(stdout).toMatch(/^> The ui baseline is main run[^]*^### /m);
      expect(stdout).not.toContain("Ignored an older");
    });

    it("says when the pull request is based on another commit", () => {
      const { stdout } = compareWith({ "run.json": mainRun, "ui.json": ui() }, [
        "--base-commit",
        "a61fa61f7df2ff3b8ff3c1e0b3bd2b2a2cf0f0aa",
      ]);
      expect(stdout).toContain(
        "(The pull request is based on a61fa61, so differences between the two commits show up here too.)",
      );
    });

    const good = { "run.json": mainRun, "ui.json": ui() };
    it.each<[string, Record<string, unknown>, string]>([
      ["nothing was downloaded", {}, "nothing was downloaded"],
      [
        "the download failed",
        { "reason.txt": "gh: Not Found (HTTP 404)\n" },
        "gh: Not Found (HTTP 404)",
      ],
      ["the results are missing", { "run.json": mainRun }, "no such file"],
      [
        "the results are cut off",
        { ...good, "ui.json": JSON.stringify(ui()).slice(0, 200) },
        "ui.json: not valid JSON",
      ],
      [
        "the results fail validation",
        { ...good, "ui.json": { ...ui(), metrics: [{ id: "ui.open" }] } },
        "metrics\\[0\\].unit must be a string",
      ],
      [
        "the results are another suite's",
        { ...good, "ui.json": ui({ suite: "data" }) },
        "not the browser benchmark's results from CI",
      ],
      [
        "the results are from a laptop",
        { ...good, "ui.json": local },
        "not the browser benchmark's results from CI",
      ],
      [
        "the results are from another commit",
        { ...good, "run.json": { ...mainRun, head_sha: "f".repeat(40) } },
        "not the run's commit",
      ],
      ["the run is null", { ...good, "run.json": "null" }, "event must be"],
      [
        "the run's id is not a number",
        { ...good, "run.json": { ...mainRun, id: "1/../../evil" } },
        "id must be a whole number",
      ],
      [
        "the run's id is not whole",
        { ...good, "run.json": { ...mainRun, id: 1.5 } },
        "id must be a whole number",
      ],
      ...(
        [
          ["event", "pull_request"],
          ["head_branch", "main2"],
          ["conclusion", "failure"],
          ["path", ".github/workflows/other.yml"],
          ["repository", "someone/studio"],
          ["head_repository", "someone/studio"],
        ] as const
      ).map(([key, value]): [string, Record<string, unknown>, string] => [
        `the run's ${key} is ${value}`,
        { ...good, "run.json": { ...mainRun, [key]: value } },
        `${key.replaceAll("_", "\\_")} must be`,
      ]),
    ])("reports the ui suite as new when %s", (_, files, reason) => {
      const { code, stdout, stderr } = compareWith(files);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(stdout).toMatch(/ 1 new, 5 unchanged\.\n/);
      const note = /^> No main run to compare the ui suite with: .*$/m;
      expect(note.exec(stdout)?.[0]).toContain(reason);
    });

    it("uses no other ui baseline when there is no main run", () => {
      const { stdout } = compareWith({}, [], ui());
      expect(stdout).toContain("> No main run to compare the ui suite with: ");
      expect(stdout).toMatch(
        /\*\*0 possible regressions, .* 6 new, 0 unchanged/,
      );
    });
  });

  // What CI passes is no tolerance at all: each metric then gets its own.
  it.each<[string, string[], string]>([
    ["no tolerance", [], "unchanged"],
    ["only --absolute", ["--absolute", "7"], "regression"],
    ["only --relative", ["--relative", "1.4"], "regression"],
  ])("with %s, compares blocking time of 28 and 173 ms", (...args) => {
    const [, tolerance, status] = args;
    dir = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const write = (name: string, median: number) => {
      const file = join(dir as string, name);
      const metrics = [metric({ id: "ui.page.next.r25.tbt", median })];
      writeFileSync(file, JSON.stringify(variant({ suite: "ui", metrics })));
      return file;
    };
    const { stdout } = run([
      ...["--baseline", write("before.json", 28)],
      ...["--current", write("after.json", 173), ...tolerance],
    ]);
    expect(stdout).toContain(`${status} | ui.page.next.r25.tbt: s | 28 ms`);
  });

  it("runs as a Node script", () => {
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [cli, "--baseline", baselineDir, "--current", currentDir],
      { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "" } },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("## Benchmark comparison (report only)");
  });
});
