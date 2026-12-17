/**
 * Turns scenario runs into results-format metrics, and renders the UI summary
 * table with budget flags and tiers.
 */
import type { BenchMetric, MetricUnit } from "../core/format";
import { summarizeSamples } from "../core/stats";
import { formatValue } from "../core/summary";
import { type BudgetResult, type BudgetTier, getBudgetResult } from "./budgets";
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
        // A percent keeps one decimal, as a time does.
        spec.unit === "ms" || spec.unit === "percent"
          ? roundMs(value)
          : Math.round(value),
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

    return {
      ...base,
      samples,
      ...summarizeSamples(samples),
      ...(spec.details ? { details: runDetails(spec.details, runs) } : {}),
    };
  });
}

/**
 * Each named run value, one per run, rounded to 0.01. Throws when a run has
 * no number for one of them, so a misnamed detail fails its scenario instead
 * of leaving details that don't line up with the samples.
 */
function runDetails(
  names: readonly string[],
  runs: readonly RunValues[],
): Record<string, number[]> {
  return Object.fromEntries(
    names.map((name) => [
      name,
      runs.map((run, index) => {
        const value = run[name];

        if (typeof value !== "number") {
          throw new Error(
            `Run ${index + 1} has no number for the detail "${name}"`,
          );
        }

        return Math.round(value * 100) / 100;
      }),
    ]),
  );
}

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
 * Plain-text table: one row per metric, grouped by scenario, with the budget,
 * and the tier or a flag for metrics over it.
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
        budget ? formatBudget(budget, metric.unit) : "",
        budget ? formatVerdict(budget) : "",
      ]);
    }
  }

  const over = metrics.filter((metric) => getBudgetResult(metric)?.over);
  const overTarget = metrics.filter(
    (metric) => getBudgetResult(metric)?.tier === "over-target",
  );
  const failed = metrics.filter((metric) => metric.error);

  return [
    ...formatTable(header, rows),
    "",
    countLine(
      "over budget",
      over.map((metric) =>
        getBudgetResult(metric)?.tier === "below-floor"
          ? `${metric.id} (below the floor)`
          : metric.id,
      ),
    ),
    countLine(
      "over the target, within the floor",
      overTarget.map((metric) => metric.id),
    ),
    ...(failed.length > 0
      ? [
          `${failed.length} metric(s) failed: ${failed.map((metric) => metric.id).join(", ")}`,
        ]
      : []),
  ].join("\n");
}

const TIER_LABELS: Record<BudgetTier, string> = {
  "below-floor": "BELOW FLOOR",
  "meets-target": "meets target",
  "over-target": "over target",
};

/** "p95 floor 200 ms, target 50.0 ms", or "max < 50.0 ms" without a target. */
function formatBudget(budget: BudgetResult, unit: MetricUnit): string {
  if (budget.target !== undefined) {
    const strict = budget.exclusive ? "< " : "";
    return `${budget.statistic} floor ${strict}${formatValue(budget.max, unit)}, target ${strict}${formatValue(budget.target, unit)}`;
  }

  return `${budget.statistic} ${budget.exclusive ? "<" : "<="} ${formatValue(budget.max, unit)}`;
}

function formatVerdict(budget: BudgetResult): string {
  if (budget.tier) {
    return TIER_LABELS[budget.tier];
  }

  return budget.over ? "OVER BUDGET" : "";
}

function countLine(what: string, ids: readonly string[]): string {
  return `${ids.length} metric(s) ${what}${ids.length > 0 ? `: ${ids.join(", ")}` : "."}`;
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
