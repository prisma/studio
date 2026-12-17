import { describe, expect, it } from "vitest";

import type { BenchMetric } from "../core/format";
import { summarizeSamples } from "../core/stats";
import {
  applyBudgets,
  findBudget,
  getBudgetResult,
  UI_BUDGETS,
} from "./budgets";

const metric = (id: string, samples: number[]): BenchMetric => ({
  id,
  kind: "timing",
  samples,
  scenario: id.split(".").slice(1, -1).join("."),
  unit: "ms",
  ...summarizeSamples(samples),
});

describe("UI budgets", () => {
  it("flags a 120 ms task in the grid, and not a 30 ms one", () => {
    const [slow, fast] = applyBudgets([
      metric("ui.grid.row-click.r500.max-long-task", [118, 121, 124]),
      metric("ui.grid.row-click.r25.max-long-task", [28, 30, 31]),
    ]);

    expect(getBudgetResult(slow!)).toMatchObject({
      max: 50,
      over: true,
      statistic: "max",
    });
    expect(getBudgetResult(fast!)).toMatchObject({ max: 50, over: false });
  });

  it("flags a long task that Chromium reports as 50 ms, since it only reports tasks over 50 ms, in whole milliseconds", () => {
    const [result] = applyBudgets([
      metric("ui.page.next.r25.max-long-task", [0, 50, 0, 0, 0]),
    ]);

    expect(getBudgetResult(result!)?.over).toBe(true);
  });

  it("flags a long task in the grid even when only two runs in five had one", () => {
    const [result] = applyBudgets([
      metric("ui.grid.arrow-keys.r25.max-long-task", [0, 0, 0, 500, 500]),
    ]);

    expect(getBudgetResult(result!)?.over).toBe(true);
  });

  it("holds every grid interaction and page turn to the long-task criterion, but no loading scenario", () => {
    const interactions = [
      "ui.page.next.r25.max-long-task",
      "ui.page.next.r500.max-long-task",
      "ui.grid.arrow-keys.r100.max-long-task",
      "ui.grid.row-click.r500.max-long-task",
      "ui.grid.scroll-y.r500.max-long-task",
    ];
    const loading = [
      "ui.open.cold.max-long-task",
      "ui.open.large-values.max-long-task",
      "ui.sidebar.many-tables.max-long-task",
      "ui.schema.many-tables.max-long-task",
    ];

    expect(interactions.filter((id) => !findBudget(id))).toEqual([]);
    expect(loading.filter((id) => findBudget(id))).toEqual([]);
  });

  it.each([
    [50, "meets-target", false],
    [51, "over-target", false],
    [200, "over-target", false],
    [201, "below-floor", true],
  ] as const)(
    "puts an input latency of %d ms at p95 in the %s tier, over budget: %s",
    (ms, tier, over) => {
      const results = applyBudgets(
        [
          "ui.grid.arrow-keys.r500",
          "ui.grid.row-click.r25",
          "ui.grid.scroll-x.r500.step-latency",
          "ui.grid.scroll-y.r500.step-latency",
        ].map((id) => metric(id, [ms, ms, ms, ms, ms])),
      );

      for (const result of results) {
        expect(getBudgetResult(result)).toMatchObject({
          max: 200,
          over,
          statistic: "p95",
          target: 50,
          tier,
        });
      }
    },
  );

  it("judges input latency at p95: one slow click in five sets the tier, one in twenty doesn't", () => {
    const [fiveRuns, twentyRuns] = applyBudgets([
      metric("ui.grid.row-click.r500", [20, 22, 25, 30, 240]),
      metric("ui.grid.row-click.r100", [...Array<number>(19).fill(30), 240]),
    ]);

    expect(getBudgetResult(fiveRuns!)).toMatchObject({
      over: true,
      tier: "below-floor",
    });
    expect(getBudgetResult(twentyRuns!)).toMatchObject({
      over: false,
      tier: "meets-target",
    });
  });

  it("holds an exclusive budget's statistic under its target too", () => {
    const budgets = [
      {
        exclusive: true,
        ids: /^ui\.test$/,
        max: 200,
        reason: "test",
        statistic: "max" as const,
        target: 50,
      },
    ];
    const tiers = [49, 50, 199, 200].map(
      (ms) =>
        getBudgetResult(applyBudgets([metric("ui.test", [ms])], budgets)[0]!)
          ?.tier,
    );

    expect(tiers).toEqual([
      "meets-target",
      "over-target",
      "over-target",
      "below-floor",
    ]);
  });

  it.each([
    [300, "meets-target", false],
    [301, "over-target", false],
    [1000, "over-target", false],
    [1001, "below-floor", true],
  ] as const)(
    "puts rows shown in %d ms (median) in the %s tier, over budget: %s",
    (ms, tier, over) => {
      const results = applyBudgets(
        [
          "ui.open.cold",
          "ui.open.large-values",
          "ui.page.next.r25",
          "ui.page.next.r500.back",
        ].map((id) => metric(id, [ms, ms, ms + 500])),
      );

      for (const result of results) {
        expect(getBudgetResult(result)).toMatchObject({
          max: 1000,
          over,
          statistic: "median",
          target: 300,
          tier,
        });
      }
    },
  );

  it("keeps long tasks a separate signal from the input tiers", () => {
    const [latency, longTask, slowLatency, noLongTask] = applyBudgets([
      metric("ui.grid.row-click.r500", [20, 25, 30]),
      metric("ui.grid.row-click.r500.max-long-task", [0, 0, 60]),
      metric("ui.grid.arrow-keys.r500", [240, 250, 260]),
      metric("ui.grid.arrow-keys.r500.max-long-task", [0, 0, 0]),
    ]);

    // A click that meets the target still has its long task flagged...
    expect(getBudgetResult(latency!)).toMatchObject({
      over: false,
      tier: "meets-target",
    });
    expect(getBudgetResult(longTask!)).toMatchObject({
      exclusive: true,
      max: 50,
      over: true,
      statistic: "max",
    });
    expect(getBudgetResult(longTask!)).not.toHaveProperty("target");
    expect(getBudgetResult(longTask!)).not.toHaveProperty("tier");
    // ...and an input below the floor flags no long task that wasn't there.
    expect(getBudgetResult(slowLatency!)).toMatchObject({
      over: true,
      tier: "below-floor",
    });
    expect(getBudgetResult(noLongTask!)?.over).toBe(false);
    expect(getBudgetResult(noLongTask!)).not.toHaveProperty("tier");
  });

  it("gives the sidebar and the schema visualizer one 1 s limit and no tier", () => {
    const results = applyBudgets([
      metric("ui.sidebar.many-tables", [900, 900, 900]),
      metric("ui.schema.many-tables", [1001, 1001, 1001]),
    ]);

    expect(results.map(getBudgetResult)).toEqual([
      expect.objectContaining({ max: 1000, over: false }),
      expect.objectContaining({ max: 1000, over: true }),
    ]);
    expect(results.map((result) => getBudgetResult(result)?.tier)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("keeps every target below its floor", () => {
    expect(
      UI_BUDGETS.filter(
        (budget) => budget.target !== undefined && budget.target >= budget.max,
      ),
    ).toEqual([]);
  });

  it("holds each typed key to the input tiers at p95: a 120 ms keystroke is over the 50 ms target, a 240 ms one below the 200 ms floor", () => {
    const [slow, slower, fast] = applyBudgets([
      metric("ui.type.search.r500", [20, 22, 25, 30, 120]),
      metric("ui.type.cell-editor.r500", [20, 22, 25, 30, 240]),
      metric("ui.type.sql-editor.rows1k", [12, 15, 18, 20, 40]),
    ]);

    expect(getBudgetResult(slow!)).toMatchObject({
      max: 200,
      over: false,
      statistic: "p95",
      target: 50,
      tier: "over-target",
    });
    expect(getBudgetResult(slower!)).toMatchObject({
      over: true,
      tier: "below-floor",
    });
    expect(getBudgetResult(fast!)).toMatchObject({
      over: false,
      tier: "meets-target",
    });
  });

  it("holds the typing scenarios' keys and the cell editor's opening key to the input tiers, and none of their other metrics", () => {
    const keys = [
      "ui.type.cell-editor.r500",
      "ui.type.cell-editor.r500.open",
      "ui.type.search.r500",
      "ui.type.sql-editor.rows1k",
    ];
    const others = [
      "ui.type.cell-editor.r500.max-long-task",
      "ui.type.search.r500.tbt",
      "ui.type.search.r500.main-thread",
      "ui.type.sql-editor.rows1k.dom-nodes",
      "ui.type.sql-editor.rows1k.data-requests",
      "ui.type.sql-editor.rows1k.data-bytes",
    ];

    expect(
      keys.map((id) => [findBudget(id)?.target, findBudget(id)?.max]),
    ).toEqual([
      [50, 200],
      [50, 200],
      [50, 200],
      [50, 200],
    ]);
    expect(others.filter((id) => findBudget(id))).toEqual([]);
  });

  it("has a budget for every main timing metric", () => {
    const ids = [
      "ui.open.cold",
      "ui.page.next.r25",
      "ui.page.next.r500.back",
      "ui.grid.arrow-keys.r25",
      "ui.grid.row-click.r500",
      "ui.grid.scroll-x.r500.step-latency",
      "ui.grid.scroll-y.r500.step-latency",
      "ui.open.large-values",
      "ui.sidebar.many-tables",
      "ui.schema.many-tables",
      "ui.type.cell-editor.r500",
      "ui.type.search.r500",
      "ui.type.sql-editor.rows1k",
    ];

    expect(ids.filter((id) => !findBudget(id))).toEqual([]);
  });

  it("leaves metrics without a budget, and failed metrics, unchanged", () => {
    const unbudgeted = metric("ui.grid.scroll-x.r500", [9000]);
    const failed = {
      ...metric("ui.open.cold", [0]),
      error: "timed out",
    };

    expect(applyBudgets([unbudgeted, failed])).toEqual([unbudgeted, failed]);
  });

  it("keeps the metric's other details", () => {
    const [result] = applyBudgets([
      {
        ...metric("ui.open.cold", [400]),
        details: { note: "kept" },
      },
    ]);

    expect(result!.details).toMatchObject({ note: "kept" });
    expect(getBudgetResult(result!)?.over).toBe(false);
  });
});
