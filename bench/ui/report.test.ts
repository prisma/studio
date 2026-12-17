import { describe, expect, it } from "vitest";

import { createSampleResults } from "../core/sample-results";
import { validateResults } from "../core/validate";
import { applyBudgets } from "./budgets";
import { failedMetric, formatUiSummary, metricId, toMetrics } from "./report";
import type { Scenario } from "./scenario";

const scenario: Scenario = {
  dataset: () => "rows5m",
  id: "grid.row-click.r500",
  metrics: [
    { kind: "timing", name: "", unit: "ms" },
    { kind: "timing", name: "max-long-task", unit: "ms" },
    { kind: "deterministic", name: "dom-nodes", unit: "count" },
  ],
  run: () => Promise.resolve({}),
  title: "Click a row at 500 rows per page",
};

const asUiResults = (metrics: ReturnType<typeof toMetrics>) =>
  createSampleResults({ metrics, suite: "ui" });

describe("toMetrics", () => {
  it("makes one metric per spec, flattening the samples of every run", () => {
    const metrics = toMetrics(
      scenario,
      [
        { "": [30.04, 31.06], "dom-nodes": 4200.4, "max-long-task": 120 },
        { "": [29.96], "dom-nodes": 4200, "max-long-task": 40 },
      ],
      "rows5m",
    );

    expect(metrics.map((metric) => metric.id)).toEqual([
      "ui.grid.row-click.r500",
      "ui.grid.row-click.r500.max-long-task",
      "ui.grid.row-click.r500.dom-nodes",
    ]);
    expect(metrics[0]).toMatchObject({
      dataset: "rows5m",
      kind: "timing",
      median: 30,
      samples: [30, 31.1, 30],
      scenario: "grid.row-click.r500",
      unit: "ms",
    });
    expect(metrics[2]!.samples).toEqual([4200, 4200]);
    expect(validateResults(asUiResults(metrics)).valid).toBe(true);
  });

  it("keeps a percent to one decimal, as it does a time", () => {
    const metrics = toMetrics(
      {
        ...scenario,
        metrics: [
          { kind: "timing", name: "", unit: "ms" },
          { kind: "timing", name: "slow-frames", unit: "percent" },
        ],
      },
      [{ "": 15.6, "slow-frames": 100 / 7 }],
      "rows5m",
    );

    expect(metrics[1]).toMatchObject({ samples: [14.3], unit: "percent" });
    expect(validateResults(asUiResults(metrics)).valid).toBe(true);
  });

  it("records the run values a spec names in its details, one per measured run", () => {
    const metrics = toMetrics(
      {
        ...scenario,
        metrics: [
          { kind: "timing", name: "", unit: "ms" },
          {
            details: ["refreshIntervalMs", "refreshHz"],
            kind: "timing",
            name: "slow-frames",
            unit: "percent",
          },
        ],
      },
      [
        {
          "": 15.6,
          refreshHz: 72.04,
          refreshIntervalMs: 13.881,
          "slow-frames": 0,
        },
        {
          "": 15.8,
          refreshHz: 71.94,
          refreshIntervalMs: 13.9,
          "slow-frames": 2.5,
        },
      ],
      "rows5m",
    );

    expect(metrics[0]).not.toHaveProperty("details");
    expect(metrics[1]!.details).toEqual({
      refreshHz: [72.04, 71.94],
      refreshIntervalMs: [13.88, 13.9],
    });
    expect(validateResults(asUiResults(metrics)).valid).toBe(true);
  });

  it("fails the scenario when a run has no number for a detail its spec names, instead of leaving it out", () => {
    expect(() =>
      toMetrics(
        {
          ...scenario,
          metrics: [
            { details: ["refreshHz"], kind: "timing", name: "", unit: "ms" },
          ],
        },
        [{ "": 15.6, refreshHz: 72.04 }, { "": 15.8 }],
        "rows5m",
      ),
    ).toThrow('Run 2 has no number for the detail "refreshHz"');
  });

  it("marks a metric no run produced as failed, keeping the file valid", () => {
    const metrics = toMetrics(scenario, [{ "": 30 }], undefined);

    expect(metrics[1]).toMatchObject({
      error: "The scenario produced no samples for this metric",
      samples: [0],
    });
    expect(metrics[1]).not.toHaveProperty("dataset");
    expect(validateResults(asUiResults(metrics)).valid).toBe(true);
  });
});

describe("failedMetric", () => {
  it("records the error, and the time until the scenario failed, on its main metric in a valid file", () => {
    const metric = failedMetric(
      scenario,
      "rows5m",
      "Timeout 30000ms exceeded",
      30_412.37,
    );

    expect(metric).toMatchObject({
      error: "Timeout 30000ms exceeded",
      id: "ui.grid.row-click.r500",
      median: 30_412.4,
      samples: [30_412.4],
    });
    expect(validateResults(asUiResults([metric]))).toMatchObject({
      valid: true,
    });
  });

  it("records a single 0 when the main metric is not a time", () => {
    const sizes: Scenario = {
      ...scenario,
      id: "bundle",
      metrics: [{ kind: "deterministic", name: "", unit: "bytes" }],
    };

    expect(failedMetric(sizes, undefined, "no bundle", 812)).toMatchObject({
      samples: [0],
      unit: "bytes",
    });
  });
});

describe("formatUiSummary", () => {
  it("shows the budget, flags metrics over it, and lists failures", () => {
    const metrics = applyBudgets([
      ...toMetrics(
        scenario,
        [{ "": 30, "dom-nodes": 4200, "max-long-task": 130 }],
        "rows5m",
      ),
      failedMetric(
        { ...scenario, id: "grid.row-click.r25" },
        "rows5m",
        "Timeout",
        30_000,
      ),
    ]);
    const summary = formatUiSummary(
      [scenario, { ...scenario, id: "grid.row-click.r25" }],
      metrics,
    );

    expect(summary).toContain("grid.row-click.r500: Click a row");
    expect(summary).toMatch(
      /ui\.grid\.row-click\.r500\.max-long-task +130 ms .*max < 50\.0 ms +OVER BUDGET$/m,
    );
    expect(summary).toMatch(
      /ui\.grid\.row-click\.r500 +30\.0 ms .*p95 floor 200 ms, target 50\.0 ms +meets target$/m,
    );
    expect(summary).toContain("ui.grid.row-click.r25  error: Timeout");
    expect(summary).toContain(
      "1 metric(s) over budget: ui.grid.row-click.r500.max-long-task",
    );
    expect(summary).toContain("1 metric(s) failed: ui.grid.row-click.r25");
  });

  it("shows each input metric's tier, and lists those over the target and below the floor", () => {
    const clicks = [
      ["grid.row-click.r25", 50],
      ["grid.row-click.r100", 51],
      ["grid.row-click.r500", 201],
    ] as const;
    const scenarios = clicks.map(([id]) => ({ ...scenario, id }));
    const metrics = applyBudgets(
      scenarios.flatMap((clickScenario, index) =>
        toMetrics(
          clickScenario,
          [{ "": clicks[index]![1], "dom-nodes": 100, "max-long-task": 0 }],
          "rows5m",
        ),
      ),
    );
    const summary = formatUiSummary(scenarios, metrics);

    expect(summary).toMatch(
      /ui\.grid\.row-click\.r25 +50\.0 ms .* +meets target$/m,
    );
    expect(summary).toMatch(
      /ui\.grid\.row-click\.r100 +51\.0 ms .* +over target$/m,
    );
    expect(summary).toMatch(
      /ui\.grid\.row-click\.r500 +201 ms .* +BELOW FLOOR$/m,
    );
    expect(summary).toContain(
      "1 metric(s) over budget: ui.grid.row-click.r500 (below the floor)",
    );
    expect(summary).toContain(
      "1 metric(s) over the target, within the floor: ui.grid.row-click.r100",
    );
    expect(validateResults(asUiResults(metrics)).valid).toBe(true);
  });

  it("marks an exclusive budget's floor and target as strict, so 50 ms over target reads as such", () => {
    const clickScenario = { ...scenario, id: "grid.row-click.r25" };
    const metrics = applyBudgets(
      toMetrics(
        clickScenario,
        [{ "": 50, "dom-nodes": 100, "max-long-task": 0 }],
        "rows5m",
      ),
      [
        {
          exclusive: true,
          ids: /^ui\.grid\.row-click\.r25$/,
          max: 200,
          reason: "test",
          statistic: "p95",
          target: 50,
        },
      ],
    );

    expect(formatUiSummary([clickScenario], metrics)).toMatch(
      /ui\.grid\.row-click\.r25 +50\.0 ms .*p95 floor < 200 ms, target < 50\.0 ms +over target$/m,
    );
  });
});

describe("metricId", () => {
  it("uses the scenario id for the main metric and appends other names", () => {
    expect(metricId(scenario, "")).toBe("ui.grid.row-click.r500");
    expect(metricId(scenario, "tbt")).toBe("ui.grid.row-click.r500.tbt");
  });
});
