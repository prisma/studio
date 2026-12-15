import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { compareMetric, compareRuns, type Comparison } from "./compare.ts";
import { loadResults, main } from "./main.ts";
import { format, renderMarkdown } from "./markdown.ts";
import { type Metric, parseResultsFile, type ResultsFile } from "./results.ts";

// The baseline fixture is slim like a committed baseline (no samples or
// details); the current fixture is a full results file.
const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
const baselineDir = join(fixtures, "baseline");
const currentDir = join(fixtures, "current");
const [baseline] = loadResults(baselineDir) as [ResultsFile];
const tolerance = { relative: 0.2, absolute: 5 };

function variant(changes: Partial<ResultsFile>): ResultsFile {
  return structuredClone({ ...baseline, ...changes });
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

  it.each([
    [25, 26, "regression"],
    [25, 24, "improvement"],
    [25, 25, "unchanged"],
  ])(
    "deterministic %d -> %d is %s, with no tolerance",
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

  it("marks a metric whose unit or kind changed as incomparable", () => {
    const result = compareMetric(
      metric({}),
      metric({ unit: "bytes", kind: "deterministic" }),
      tolerance,
    );
    expect(result.status).toBe("incomparable");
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
  });

  it("reports new and missing metrics", () => {
    const current = variant({
      metrics: [metric({ id: "data.new" }), ...baseline.metrics.slice(1)],
    });
    const result = statuses(compareRuns([baseline], [current]));
    expect(result["data.new"]).toBe("new");
    expect(result["data.page.first"]).toBe("missing");
  });

  it("refuses a baseline that was not recorded on CI", () => {
    const laptop = variant({});
    laptop.environment.ci = false;
    expect(() => compareRuns([laptop], [baseline])).toThrow(
      /was not recorded on CI/,
    );
  });

  it("warns when the dataset or hardware differ, or the current run is not from CI", () => {
    const current = variant({ datasets: [{ name: "example", rows: 1_000 }] });
    current.environment.cpuModel = "Apple M1";
    current.environment.ci = false;
    const [suite] = compareRuns([baseline], [current]).suites;
    expect(suite?.warnings.join("\n")).toMatch(
      /not recorded on CI[\s\S]*Dataset differs: baseline example \(100000 rows\), current example \(1000 rows\)[\s\S]*CPU differs/,
    );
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

  it("uses the newest file per suite", () => {
    const older = variant({
      startedAt: "2026-12-14T00:00:00.000Z",
      metrics: [],
    });
    const comparison = compareRuns([baseline], [baseline, older]);
    expect(comparison.counts.unchanged).toBe(baseline.metrics.length);
    expect(comparison.notes[0]).toMatch(/Ignored an older current file/);
  });
});

describe("parseResultsFile", () => {
  const raw = () =>
    JSON.parse(readFileSync(join(baselineDir, "data.json"), "utf8")) as {
      schemaVersion: number;
      environment: Record<string, unknown>;
      metrics: Record<string, unknown>[];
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
      "unit seconds",
      (f) => (f.metrics[0]!.unit = "s"),
      /metrics\[0\].unit must be ms \| bytes \| count/,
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
  ])("rejects %s", (_, mutate, message) => {
    const file = raw();
    mutate(file);
    expect(() => parseResultsFile(file, "x.json")).toThrow(message);
  });
});

describe("renderMarkdown", () => {
  it("states the tolerance it used", () => {
    const comparison = compareRuns([baseline], [baseline], {
      relative: 0.07,
      absolute: 2,
    });
    expect(renderMarkdown(comparison)).toContain(
      "by more than 7 % of the baseline and by more than 2 ms.",
    );
  });

  it("lists flagged metrics first and formats units", () => {
    const markdown = renderMarkdown(
      compareRuns([baseline], loadResults(currentDir)),
    );
    expect(markdown).toContain(
      "**1 possible regression**, 0 failed, 0 improvements, 4 unchanged, 0 new, 0 missing, 0 incomparable.",
    );
    const flagged = markdown.split("<details>")[0];
    expect(flagged).toContain(
      "| ▲ regression | data.page.first: First page, 25 rows | 12.4 ms | 112.9 ms | +100.5 ms (+810 %) | 115 ms |",
    );
    expect(flagged).not.toContain("data.page.deep");
    expect(markdown).toContain("| 18.2 kB | 18.2 kB | ±0 B (±0 %) |");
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
    [25, "count", "25"],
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
