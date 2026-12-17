import { describe, expect, it } from "vitest";

import type { BenchMetric } from "../core/format";
import { summarizeSamples } from "../core/stats";
import { applyBudgets, findBudget, getBudgetResult } from "./budgets";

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

  it("holds input latency to 100 ms at p95, so one slow click in five is flagged", () => {
    const [result] = applyBudgets([
      metric("ui.grid.arrow-keys.r500", [20, 22, 25, 30, 140]),
    ]);

    expect(getBudgetResult(result!)).toMatchObject({
      max: 100,
      over: true,
      statistic: "p95",
    });
  });

  it("holds each typed key to 50 ms at p95, so a 120 ms keystroke is flagged", () => {
    const [slow, fast] = applyBudgets([
      metric("ui.type.search.r500", [20, 22, 25, 30, 120]),
      metric("ui.type.sql-editor.rows1k", [12, 15, 18, 20, 40]),
    ]);

    expect(getBudgetResult(slow!)).toMatchObject({
      max: 50,
      over: true,
      statistic: "p95",
    });
    expect(getBudgetResult(fast!)).toMatchObject({ max: 50, over: false });
  });

  it("holds the typing scenarios' keys and the cell editor's opening key to the typing budget, and none of their other metrics", () => {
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

    expect(keys.map((id) => findBudget(id)?.max)).toEqual([50, 50, 50, 50]);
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
