// Renders a comparison as the Markdown the CI job writes to its job summary.

import {
  ATTENTION,
  type Comparison,
  type CountKey,
  type MetricComparison,
  type MetricStatus,
  type PlanComparison,
  type RunInfo,
  type SuiteComparison,
  type Tolerance,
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
  const local = comparison.suites.every((suite) => suite.mode === "local");
  // Twelve significant digits keep a small tolerance (1.001) and drop float
  // noise (1.0700000000000001).
  const factorOf = ({ relative }: Tolerance) =>
    Number((1 + relative).toPrecision(12));
  const factor = factorOf(tolerance);
  const hasPercent = comparison.suites.some((suite) =>
    suite.metrics.some((metric) => metric.unit === "percent"),
  );
  const exceptions = comparison.exceptions.map(
    ({ what, unit, tolerance: own }) =>
      `${what} ${own.relative > 0 ? `${factorOf(own)}× and ` : ""}${own.absolute} ${unit}`,
  );
  const lines = [
    local
      ? "## Local benchmark comparison (same machine, not CI)"
      : "## Benchmark comparison (report only)",
    "",
    `**${describeCounts(counts, ATTENTION)}**; ${describeCounts(counts, ["improvement", "new", "unchanged"])}.`,
    "",
    [
      local
        ? "Use it to measure a change before and after on one machine; its numbers say nothing about CI."
        : "Nothing flagged here fails this job. Plan changes and deterministic changes are the main signal.",
      "A deterministic metric (rows, bytes, counts) is flagged as changed on any difference, in either direction, and a query plan whose node types differ from the baseline's is flagged as a plan change: check that the change was intended.",
      `Timings are lower-is-better${local ? "" : " and only a rough check"}: one is flagged when its median is more than ${factor}× the baseline's or less than 1/${factor} of it (a tolerance of ${Number((tolerance.relative * 100).toPrecision(12))} %), and moves by more than ${tolerance.absolute} ms${hasPercent && exceptions.length === 0 ? ` (${tolerance.absolute} percentage points for a percent)` : ""}${local ? "." : ", because the same code can take about twice as long on another CI runner."}`,
      exceptions.length > 0 &&
        `Some timings vary more between runners and get more room: ${exceptions.join(", ")}.`,
    ]
      .filter(Boolean)
      .join(" "),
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
  if (suite.mode === "local") {
    lines.push(
      "",
      `Local comparison: both runs come from the same machine (${escape(suite.current.machine)}), not from CI.`,
    );
  }
  for (const warning of suite.warnings)
    lines.push("", `> ⚠️ ${escape(warning)}`);

  // Without a baseline every metric is new, so the full table says it all.
  const flagged = suite.metrics.filter(
    (metric) => metric.status !== "unchanged",
  );
  if (suite.baseline && flagged.length > 0) lines.push("", ...table(flagged));
  const plans = suite.metrics.filter((metric) => metric.plan?.changed);
  if (plans.length > 0) {
    lines.push("", "Query plans that changed:", "", ...planTable(plans));
  }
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
        m.baseline ? format(m.baseline.median, m.baseline.unit) : "–",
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

function planTable(metrics: MetricComparison[]): string[] {
  const nodes = (types: string[] | null) =>
    types === null
      ? "none recorded"
      : types.length === 0
        ? "no plan nodes"
        : types.map(escape).join(", ");
  return [
    "| Metric | Baseline plan | Current plan | Change |",
    "| --- | --- | --- | --- |",
    ...metrics.map((m) => {
      const plan = m.plan as PlanComparison;
      return [
        "",
        `${escape(m.id)}: ${escape(m.scenario)}`,
        nodes(plan.baseline),
        nodes(plan.current),
        planChange(plan),
        "",
      ]
        .join(" | ")
        .trim();
    }),
  ];
}

function planChange({ baseline, current }: PlanComparison): string {
  const before = baseline ?? [];
  const after = current ?? [];
  const added = after.filter((type) => !before.includes(type));
  const removed = before.filter((type) => !after.includes(type));
  return [
    ...added.map((type) => `+${escape(type)}`),
    ...removed.map((type) => `−${escape(type)}`),
  ].join(", ");
}

function change({ delta, baseline, unit }: MetricComparison): string {
  if (delta === null || baseline === null) return "–";
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "±";
  const percent =
    baseline.median === 0
      ? ""
      : ` (${sign}${Math.abs((delta / baseline.median) * 100).toFixed(0)} %)`;
  // A percent changes by percentage points, which "%" would confuse with the
  // relative change after it.
  const amount =
    unit === "percent"
      ? `${round(Math.abs(delta))} points`
      : format(Math.abs(delta), unit);
  return `${sign}${amount}${percent}`;
}

export function format(value: number, unit: MetricUnit): string {
  if (unit === "ms") return `${round(value)} ms`;
  if (unit === "count") return `${round(value)}`;
  if (unit === "percent") return `${round(value)} %`;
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
  const cpu = run.cpu.startsWith(run.runner) ? "" : ` (${escape(run.cpu)})`;
  return `${escape(commit)} on ${escape(run.runner)}${cpu}${run.ci ? "" : " (not CI)"}, ${escape(run.startedAt)}`;
}

const NOUNS: Record<CountKey, [one: string, many: string]> = {
  regression: ["possible regression", "possible regressions"],
  changed: ["deterministic change", "deterministic changes"],
  "plan-changed": ["plan change", "plan changes"],
  failed: ["failed", "failed"],
  missing: ["missing", "missing"],
  incomparable: ["incomparable", "incomparable"],
  improvement: ["improvement", "improvements"],
  new: ["new", "new"],
  unchanged: ["unchanged", "unchanged"],
};

/** For example "1 possible regression, 2 failed". */
export function describeCounts(
  counts: Record<CountKey, number>,
  keys: readonly CountKey[],
): string {
  return keys
    .map((key) => {
      const [one, many] = NOUNS[key];
      return `${counts[key]} ${counts[key] === 1 ? one : many}`;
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
