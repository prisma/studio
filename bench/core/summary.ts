import type { BenchMetric, BenchResults, MetricUnit } from "./format";

interface SummaryRow {
  timing: BenchMetric;
  attached: Map<string, BenchMetric>;
}

/**
 * Renders results as a plain-text table: one row per timing metric, with the
 * median of each deterministic metric attached to it (`<timing id>.<name>`)
 * as an extra column. Deterministic metrics without a timing metric get a
 * row of their own.
 */
export function formatSummary(results: BenchResults): string {
  const rows = groupMetrics(results.metrics);
  const attachedNames = [
    ...new Set(rows.flatMap((row) => [...row.attached.keys()])),
  ];
  const header = [
    "Metric",
    "Median",
    "p95",
    "Min",
    "Max",
    ...attachedNames.map(capitalize),
  ];
  const body = rows.map((row) => [
    row.timing.id,
    ...(row.timing.error
      ? [`error: ${row.timing.error}`, "", "", ""]
      : [
          formatValue(row.timing.median, row.timing.unit),
          formatValue(row.timing.p95, row.timing.unit),
          formatValue(row.timing.min, row.timing.unit),
          formatValue(row.timing.max, row.timing.unit),
        ]),
    ...attachedNames.map((name) => {
      const metric = row.attached.get(name);

      if (!metric) {
        return "";
      }

      return metric.error
        ? `error: ${metric.error}`
        : formatValue(metric.median, metric.unit);
    }),
  ]);

  const { config, datasets, environment, studio, suite, target } = results;
  const lines = [
    `Studio ${suite} benchmark: ${target.label}`,
    `Studio ${studio.version} at ${studio.commit}`,
    `${environment.cpuModel}, ${environment.cpuCount} CPUs, ${formatValue(environment.memoryMb * 1_000_000, "bytes")} memory, ${environment.os}${environment.ci ? ", CI" : ""}`,
    `Datasets: ${datasets.map(formatDataset).join("; ") || "none"}`,
    `${config.measuredRuns} measured runs after ${config.warmupRuns} warmup runs. Median and p95 (nearest rank) of the measured runs.`,
    "",
    ...formatTable(header, body),
  ];

  return lines.join("\n");
}

export function formatValue(value: number, unit: MetricUnit): string {
  switch (unit) {
    case "ms":
      return value >= 100
        ? `${Math.round(value)} ms`
        : `${value.toFixed(1)} ms`;
    case "bytes":
      if (value >= 1_000_000_000)
        return `${(value / 1_000_000_000).toFixed(1)} GB`;
      if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} MB`;
      if (value >= 1_000) return `${(value / 1_000).toFixed(1)} kB`;
      return `${Math.round(value)} B`;
    case "count":
      return Number.isInteger(value)
        ? value.toLocaleString("en-US")
        : value.toFixed(1);
    case "percent":
      return `${value.toFixed(1)} %`;
  }
}

function groupMetrics(metrics: readonly BenchMetric[]): SummaryRow[] {
  const rows = new Map<string, SummaryRow>();

  for (const metric of metrics) {
    if (metric.kind === "timing") {
      rows.set(metric.id, { timing: metric, attached: new Map() });
    }
  }

  for (const metric of metrics) {
    if (metric.kind === "timing") continue;

    const parentId = metric.id.slice(0, metric.id.lastIndexOf("."));
    const parent = rows.get(parentId);

    if (parent?.timing.kind === "timing") {
      parent.attached.set(metric.id.slice(parentId.length + 1), metric);
    } else {
      rows.set(metric.id, { timing: metric, attached: new Map() });
    }
  }

  return [...rows.values()];
}

function formatDataset(dataset: BenchResults["datasets"][number]): string {
  const parts = [
    dataset.rows !== undefined
      ? `${formatValue(dataset.rows, "count")} rows`
      : null,
    dataset.tables !== undefined
      ? `${formatValue(dataset.tables, "count")} ${dataset.tables === 1 ? "table" : "tables"}`
      : null,
    dataset.scale !== undefined ? `scale ${dataset.scale}` : null,
    dataset.source ?? null,
  ].filter(Boolean);

  return parts.length > 0
    ? `${dataset.name} (${parts.join(", ")})`
    : dataset.name;
}

function formatTable(header: string[], body: string[][]): string[] {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...body.map((row) => row[column]?.length ?? 0)),
  );
  const render = (row: string[]) =>
    row
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column]!)
          : cell.padStart(widths[column]!),
      )
      .join("  ")
      .trimEnd();

  return [
    render(header),
    widths.map((width) => "-".repeat(width)).join("  "),
    ...body.map(render),
  ];
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
