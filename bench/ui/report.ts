/**
 * Turns scenario runs into results-format metrics, and renders the UI summary
 * table with budget flags.
 */
import type { BenchMetric } from "../core/format";
import { summarizeSamples } from "../core/stats";
import { formatValue } from "../core/summary";
import { getBudgetResult } from "./budgets";
import type { RunValues, Scenario } from "./scenario";
import { roundMs } from "./stats";

export function metricId(scenario: Scenario, name: string): string {
  return name ? `ui.${scenario.id}.${name}` : `ui.${scenario.id}`;
}

/** One metric per `scenario.metrics` entry, with every measured sample. */
export function toMetrics(
  scenario: Scenario,
  runs: readonly RunValues[],
  dataset: string | undefined,
): BenchMetric[] {
  return scenario.metrics.map((spec) => {
    const samples = runs
      .flatMap((run) => {
        const value = run[spec.name];
        return value === undefined
          ? []
          : Array.isArray(value)
            ? value
            : [value];
      })
      .map((value) =>
        spec.unit === "ms" ? roundMs(value) : Math.round(value),
      );
    const base = {
      id: metricId(scenario, spec.name),
      kind: spec.kind,
      scenario: scenario.id,
      unit: spec.unit,
      ...(dataset ? { dataset } : {}),
    };

    if (samples.length === 0) {
      return {
        ...base,
        error: "The scenario produced no samples for this metric",
        ...summarizeSamples([0]),
        samples: [0],
      };
    }

    return { ...base, samples, ...summarizeSamples(samples) };
  });
}

/**
 * The scenario's main metric, marked as failed. The results format needs at
 * least one sample, so it holds a single 0; readers must check `error` first.
 */
/**
 * A failed scenario, recorded on its main metric. As the results format asks,
 * a timing metric holds the time until the scenario failed; a size or count
 * holds a single 0.
 */
export function failedMetric(
  scenario: Scenario,
  dataset: string | undefined,
  error: string,
  elapsedMs: number,
): BenchMetric {
  const spec = scenario.metrics[0]!;
  const value = spec.unit === "ms" ? roundMs(elapsedMs) : 0;

  return {
    ...(dataset ? { dataset } : {}),
    error,
    id: metricId(scenario, spec.name),
    kind: spec.kind,
    max: value,
    median: value,
    min: value,
    p95: value,
    samples: [value],
    scenario: scenario.id,
    unit: spec.unit,
  };
}

/**
 * Plain-text table: one row per metric, grouped by scenario, with the budget
 * and a flag for metrics over it.
 */
export function formatUiSummary(
  scenarios: readonly Scenario[],
  metrics: readonly BenchMetric[],
): string {
  const header = ["Metric", "Median", "p95", "Min", "Max", "n", "Budget", ""];
  const rows: string[][] = [];

  for (const scenario of scenarios) {
    const scenarioMetrics = metrics.filter(
      (metric) => metric.scenario === scenario.id,
    );

    if (scenarioMetrics.length === 0) {
      continue;
    }

    rows.push([`${scenario.id}: ${scenario.title}`]);

    for (const metric of scenarioMetrics) {
      if (metric.error) {
        rows.push([`  ${metric.id}`, `error: ${metric.error}`]);
        continue;
      }

      const budget = getBudgetResult(metric);
      rows.push([
        `  ${metric.id}`,
        formatValue(metric.median, metric.unit),
        formatValue(metric.p95, metric.unit),
        formatValue(metric.min, metric.unit),
        formatValue(metric.max, metric.unit),
        String(metric.samples.length),
        budget
          ? `${budget.statistic} <= ${formatValue(budget.max, metric.unit)}`
          : "",
        budget?.over ? "OVER BUDGET" : "",
      ]);
    }
  }

  const over = metrics.filter((metric) => getBudgetResult(metric)?.over);
  const failed = metrics.filter((metric) => metric.error);

  return [
    ...formatTable(header, rows),
    "",
    `${over.length} metric(s) over budget${over.length > 0 ? `: ${over.map((metric) => metric.id).join(", ")}` : "."}`,
    ...(failed.length > 0
      ? [
          `${failed.length} metric(s) failed: ${failed.map((metric) => metric.id).join(", ")}`,
        ]
      : []),
  ].join("\n");
}

function formatTable(header: string[], rows: string[][]): string[] {
  const tableRows = rows.filter((row) => row.length > 2);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...tableRows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (row: string[]) =>
    row
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column]!)
          : cell.padStart(widths[column]!),
      )
      .join("  ")
      .trimEnd();

  return [
    line(header),
    line(widths.map((width) => "-".repeat(width))),
    ...rows.map((row) => (row.length > 2 ? line(row) : row.join("  "))),
  ];
}
