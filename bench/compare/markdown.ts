// Renders a comparison as the Markdown the CI job writes to its job summary.

import {
  ATTENTION,
  type Comparison,
  type MetricComparison,
  type MetricStatus,
  type RunInfo,
  type SuiteComparison,
} from "./compare.ts";
import type { MetricUnit } from "./results.ts";

const LABELS: Record<MetricStatus, string> = {
  regression: "▲ regression",
  changed: "≠ changed",
  failed: "✖ failed",
  improvement: "▼ improvement",
  unchanged: "unchanged",
  new: "new",
  missing: "missing",
  incomparable: "unit or kind changed",
};

export function renderMarkdown(comparison: Comparison): string {
  const { counts, tolerance } = comparison;
  const lines = [
    "## Benchmark comparison (report only)",
    "",
    `**${describeCounts(counts, ATTENTION)}**; ${describeCounts(counts, ["improvement", "new", "unchanged"])}.`,
    "",
    `This job never fails the pull request. Timings are lower-is-better: one is flagged when its median moves by more than ${Number((tolerance.relative * 100).toFixed(2))} % of the baseline and by more than ${tolerance.absolute} ms. A deterministic metric (rows, bytes, counts) is flagged as changed on any difference, in either direction: check that the change was intended.`,
  ];
  for (const note of comparison.notes) lines.push("", `> ${escape(note)}`);
  for (const suite of comparison.suites) lines.push("", ...renderSuite(suite));
  return `${lines.join("\n")}\n`;
}

function renderSuite(suite: SuiteComparison): string[] {
  const lines = [
    `### ${escape(suite.suite)}: ${escape(suite.current.dataset)}`,
    "",
    `Baseline: ${describeRun(suite.baseline)}. Current: ${describeRun(suite.current)}.`,
  ];
  for (const warning of suite.warnings)
    lines.push("", `> ⚠️ ${escape(warning)}`);

  // Without a baseline every metric is new, so the full table says it all.
  const flagged = suite.metrics.filter(
    (metric) => metric.status !== "unchanged",
  );
  if (suite.baseline && flagged.length > 0) lines.push("", ...table(flagged));
  lines.push(
    "",
    `<details><summary>All ${suite.metrics.length} metrics</summary>`,
    "",
    ...table(suite.metrics),
    "",
    "</details>",
  );
  return lines;
}

function table(metrics: MetricComparison[]): string[] {
  return [
    "| Status | Metric | Baseline median | Current median | Change | Current p95 |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...metrics.map((m) =>
      [
        "",
        LABELS[m.status],
        `${escape(m.id)}: ${escape(m.scenario)}${m.error ? ` (${escape(m.error)})` : ""}`,
        m.baseline ? format(m.baseline.median, m.unit) : "–",
        m.current ? format(m.current.median, m.unit) : "–",
        change(m),
        m.current ? format(m.current.p95, m.unit) : "–",
        "",
      ]
        .join(" | ")
        .trim(),
    ),
  ];
}

function change({ delta, baseline, unit }: MetricComparison): string {
  if (delta === null || baseline === null) return "–";
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "±";
  const percent =
    baseline.median === 0
      ? ""
      : ` (${sign}${Math.abs((delta / baseline.median) * 100).toFixed(0)} %)`;
  return `${sign}${format(Math.abs(delta), unit)}${percent}`;
}

export function format(value: number, unit: MetricUnit): string {
  if (unit === "ms") return `${round(value)} ms`;
  if (unit === "count") return `${round(value)}`;
  if (Math.abs(value) >= 1_000_000) return `${round(value / 1_000_000)} MB`;
  if (Math.abs(value) >= 1_000) return `${round(value / 1_000)} kB`;
  return `${round(value)} B`;
}

function round(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(Math.abs(value) < 1 ? 2 : 1);
}

function describeRun(run: RunInfo | null): string {
  if (!run) return "none";
  const commit = run.commit.replace(/^([0-9a-f]{7})[0-9a-f]+/, "$1");
  return `${escape(commit)} on ${escape(run.runner)}${run.ci ? "" : " (not CI)"}, ${escape(run.startedAt)}`;
}

const NOUNS: Record<MetricStatus, [one: string, many: string]> = {
  regression: ["possible regression", "possible regressions"],
  changed: ["deterministic change", "deterministic changes"],
  failed: ["failed", "failed"],
  missing: ["missing", "missing"],
  incomparable: ["incomparable", "incomparable"],
  improvement: ["improvement", "improvements"],
  new: ["new", "new"],
  unchanged: ["unchanged", "unchanged"],
};

/** For example "1 possible regression, 2 failed". */
export function describeCounts(
  counts: Record<MetricStatus, number>,
  statuses: readonly MetricStatus[],
): string {
  return statuses
    .map((status) => {
      const [one, many] = NOUNS[status];
      return `${counts[status]} ${counts[status] === 1 ? one : many}`;
    })
    .join(", ");
}

// Results come from the code under test, so keep their text from breaking the
// table or adding markup to the summary.
function escape(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_[\]<>|]/g, (char) => `\\${char}`);
}
