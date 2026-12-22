// Compares two results files metric by metric. Deterministic metrics (rows,
// bytes, counts) are flagged as changed on any difference, in either direction,
// and so is a query plan whose node types differ from the baseline's.
// Timings are lower-is-better and flagged only when the median grows past
// (1 + relative) times the baseline's or shrinks below 1 / (1 + relative) of
// it, and moves by more than an absolute floor, so sub-millisecond noise on
// tiny numbers never flaps.
//
// CI results are compared only with a CI baseline. Two local results files are
// compared only when they come from the same environment (OS, CPU, memory,
// PostgreSQL, browser), to measure a change before and after on one machine.

import type { Metric, MetricKind, MetricUnit, ResultsFile } from "./results.ts";

export interface Tolerance {
  /** Fraction of the baseline median, for example 0.2 for 20 %. */
  relative: number;
  /** Floor in the metric's own unit: ms, or percentage points for a percent. */
  absolute: number;
}

// Measured on GitHub's runners, which mix CPU models: across ten runs of one
// commit, each timing's slowest median was 1.9 to 3.6 times its fastest, and
// at most 2.4 times once the floor leaves out timings under a few ms. This is
// the smallest round tolerance that flags none of those runs against another,
// so CI timings only catch slowdowns of about 2.4 times or more. See
// "Tolerances measured on CI" in Architecture/benchmark.md.
export const DEFAULT_TOLERANCE: Tolerance = { relative: 1.4, absolute: 7 };

export interface ToleranceException {
  /** What it applies to, for the summary. */
  what: string;
  unit: string;
  tolerance: Tolerance;
}

// Browser timings that move more than that between runners on unchanged code.
// Blocking time and the longest task are 0 until a task passes Chromium's 50 ms
// long-task limit, so a slower CPU can take them from 0 to well over 50 ms. A
// percent stops at 100, so a factor would never flag a high baseline. See
// "Tolerances measured on CI" in Architecture/benchmark.md.
const EXCEPTIONS: (ToleranceException & {
  applies: (metric: { id: string; unit: MetricUnit }) => boolean;
})[] = [
  {
    what: "total blocking time",
    unit: "ms",
    tolerance: { relative: 2, absolute: 200 },
    applies: ({ id }) => id.endsWith(".tbt"),
  },
  {
    what: "the longest task",
    unit: "ms",
    tolerance: { relative: 1.4, absolute: 100 },
    applies: ({ id }) => id.endsWith(".max-long-task"),
  },
  {
    what: "a percent",
    unit: "percentage points",
    tolerance: { relative: 0, absolute: 40 },
    applies: ({ unit }) => unit === "percent",
  },
];

export const STATUSES = [
  "regression",
  "changed",
  "failed",
  "missing",
  "incomparable",
  "improvement",
  "new",
  "unchanged",
] as const;
export type MetricStatus = (typeof STATUSES)[number];

/**
 * What a comparison counts: each metric's status, plus plan changes, which a
 * timing metric can have whatever its status.
 */
export type CountKey = MetricStatus | "plan-changed";
const COUNT_KEYS: readonly CountKey[] = [...STATUSES, "plan-changed"];

/** Counts that need a look before merging. */
export const ATTENTION: readonly CountKey[] = [
  "regression",
  "changed",
  "plan-changed",
  "failed",
  "missing",
  "incomparable",
];

export interface PlanComparison {
  /** Node types of the baseline's plans, or null when it recorded none. */
  baseline: string[] | null;
  current: string[] | null;
  changed: boolean;
}

export interface MetricComparison {
  id: string;
  scenario: string;
  unit: MetricUnit;
  kind: MetricKind;
  status: MetricStatus;
  /** The baseline's own unit, which differs from `unit` when incomparable. */
  baseline: { median: number; p95: number; unit: MetricUnit } | null;
  current: { median: number; p95: number } | null;
  /** current median minus baseline median. */
  delta: number | null;
  /** Largest change in the direction of `delta` that is still "unchanged". */
  allowed: number | null;
  /** Why the current run of this scenario failed. */
  error?: string;
  /** Set when either run recorded query plan node types for this metric. */
  plan?: PlanComparison;
}

export interface RunInfo {
  commit: string;
  startedAt: string;
  dataset: string;
  runner: string;
  /** CPU model and count, for example "AMD EPYC 7763 64-Core Processor x4". */
  cpu: string;
  ci: boolean;
  /** OS, CPU, memory and PostgreSQL version. */
  machine: string;
}

export interface SuiteComparison {
  suite: string;
  /** "local" when both runs come from the same machine, outside CI. */
  mode: "ci" | "local";
  baseline: RunInfo | null;
  current: RunInfo;
  warnings: string[];
  counts: Record<CountKey, number>;
  metrics: MetricComparison[];
}

export interface Comparison {
  schemaVersion: 1;
  tolerance: Tolerance;
  /** The exceptions to `tolerance` that apply to a metric compared here. */
  exceptions: ToleranceException[];
  counts: Record<CountKey, number>;
  notes: string[];
  suites: SuiteComparison[];
}

/** A `tolerance` that is passed in applies to every metric, without exceptions. */
export function compareRuns(
  baselines: ResultsFile[],
  currents: ResultsFile[],
  tolerance?: Tolerance,
): Comparison {
  const exceptions = tolerance ? [] : EXCEPTIONS;
  const toleranceFor = (metric: Metric) =>
    exceptions.find(({ applies }) => applies(metric))?.tolerance ??
    tolerance ??
    DEFAULT_TOLERANCE;
  const notes: string[] = [];
  const baselineBySuite = latestPerSuite(baselines, "baseline", notes);
  const currentBySuite = latestPerSuite(currents, "current", notes);

  for (const [suite, baseline] of baselineBySuite) {
    const current = currentBySuite.get(suite);
    if (current) assertComparable(suite, baseline, current);
    if (!current) {
      notes.push(`Suite "${suite}" has a baseline but did not run.`);
    }
  }

  const suites = [...currentBySuite.values()].map((current) =>
    compareSuite(
      baselineBySuite.get(current.suite) ?? null,
      current,
      toleranceFor,
    ),
  );

  return {
    schemaVersion: 1,
    tolerance: tolerance ?? DEFAULT_TOLERANCE,
    exceptions: exceptions
      .filter(({ applies }) => suites.some((s) => s.metrics.some(applies)))
      .map(({ what, unit, tolerance }) => ({ what, unit, tolerance })),
    counts: sumCounts(suites.map((suite) => suite.counts)),
    notes,
    suites,
  };
}

function assertComparable(
  suite: string,
  baseline: ResultsFile,
  current: ResultsFile,
) {
  const where = (file: ResultsFile) =>
    file.environment.ci ? "on CI" : "locally";
  if (baseline.environment.ci !== current.environment.ci) {
    throw new Error(
      `The ${suite} baseline was recorded ${where(baseline)} and the current results ${where(current)}. Compare CI results only with a CI baseline, and a local run only with another run on the same machine.`,
    );
  }
  const differences = environmentDifferences(baseline, current);
  if (!current.environment.ci && differences.length > 0) {
    throw new Error(
      `The ${suite} baseline and current results are both local but come from different environments: ${differences.join(" ")} Compare local runs only on the same machine.`,
    );
  }
}

function compareSuite(
  baseline: ResultsFile | null,
  current: ResultsFile,
  toleranceFor: (metric: Metric) => Tolerance,
): SuiteComparison {
  const warnings = baseline ? describeDifferences(baseline, current) : [];
  if (!baseline) {
    warnings.push(
      `No baseline for suite "${current.suite}" yet, so every metric is new. See "CI reporting job" in Architecture/benchmark.md.`,
    );
  }

  const baselineMetrics = new Map(baseline?.metrics.map((m) => [m.id, m]));
  const metrics = current.metrics.map((metric) =>
    compareMetric(
      baselineMetrics.get(metric.id) ?? null,
      metric,
      toleranceFor(metric),
    ),
  );
  const currentIds = new Set(current.metrics.map((m) => m.id));
  for (const metric of baseline?.metrics ?? []) {
    if (!currentIds.has(metric.id)) {
      metrics.push(compareMetric(metric, null, toleranceFor(metric)));
    }
  }

  return {
    suite: current.suite,
    mode: current.environment.ci ? "ci" : "local",
    baseline: baseline && runInfo(baseline),
    current: runInfo(current),
    warnings,
    counts: sumCounts(
      metrics.map(({ status, plan }) => ({
        [status]: 1,
        "plan-changed": plan?.changed ? 1 : 0,
      })),
    ),
    metrics,
  };
}

export function compareMetric(
  baseline: Metric | null,
  current: Metric | null,
  tolerance: Tolerance,
): MetricComparison {
  const reference = (current ?? baseline) as Metric;
  // A failed scenario's numbers mean nothing, so it is never compared.
  const usable = baseline?.error ? null : baseline;
  const result: MetricComparison = {
    id: reference.id,
    scenario: reference.scenario,
    unit: reference.unit,
    kind: reference.kind,
    status: !current ? "missing" : current.error ? "failed" : "new",
    baseline: usable && {
      median: usable.median,
      p95: usable.p95,
      unit: usable.unit,
    },
    current:
      current && !current.error
        ? { median: current.median, p95: current.p95 }
        : null,
    delta: null,
    allowed: null,
    ...(current?.error ? { error: current.error } : {}),
  };
  if (!usable || !current || current.error) return result;
  if (usable.unit !== current.unit || usable.kind !== current.kind) {
    return { ...result, status: "incomparable" };
  }
  const plan = comparePlans(usable, current);
  if (plan) result.plan = plan;

  const delta = current.median - usable.median;
  if (current.kind === "deterministic") {
    const status = delta === 0 ? "unchanged" : "changed";
    return { ...result, status, delta, allowed: 0 };
  }
  // A regression is a median more than (1 + relative) times the baseline's,
  // an improvement one less than 1 / (1 + relative) of it: the same factor
  // both ways. A share of the baseline would make an improvement unreachable
  // once the tolerance passes 100 %.
  const allowed = Math.max(
    delta >= 0
      ? tolerance.relative * usable.median
      : usable.median - usable.median / (1 + tolerance.relative),
    tolerance.absolute,
  );
  const status =
    delta > allowed
      ? "regression"
      : -delta > allowed
        ? "improvement"
        : "unchanged";
  return { ...result, status, delta, allowed };
}

function comparePlans(
  baseline: Metric,
  current: Metric,
): PlanComparison | undefined {
  const before = baseline.details?.planNodeTypes ?? null;
  const after = current.details?.planNodeTypes ?? null;
  if (!before && !after) return undefined;
  // Both lists are sorted and without duplicates (see parseResultsFile).
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  return { baseline: before, current: after, changed };
}

function pushDifference(
  into: string[],
  what: string,
  before: unknown,
  after: unknown,
) {
  if (before !== after) {
    into.push(
      `${what} differs: baseline ${String(before)}, current ${String(after)}.`,
    );
  }
}

/** What must match for two local runs to be compared. */
function environmentDifferences(baseline: ResultsFile, current: ResultsFile) {
  const differences: string[] = [];
  const [before, after] = [baseline.environment, current.environment];
  pushDifference(differences, "OS", before.os, after.os);
  pushDifference(
    differences,
    "CPU",
    `${before.cpuModel} x${before.cpuCount}`,
    `${after.cpuModel} x${after.cpuCount}`,
  );
  pushDifference(
    differences,
    "Memory",
    `${before.memoryMb} MB`,
    `${after.memoryMb} MB`,
  );
  pushDifference(differences, "PostgreSQL", before.postgres, after.postgres);
  pushDifference(differences, "Browser", before.browser, after.browser);
  return differences;
}

function describeDifferences(baseline: ResultsFile, current: ResultsFile) {
  const warnings: string[] = [];
  const differ = (what: string, before: unknown, after: unknown) =>
    pushDifference(warnings, what, before, after);
  differ("Dataset", datasetLabel(baseline), datasetLabel(current));
  differ("Dataset source", datasetSources(baseline), datasetSources(current));
  differ(
    "Target",
    `${baseline.target.kind}:${baseline.target.label}`,
    `${current.target.kind}:${current.target.label}`,
  );
  differ(
    "CPU",
    `${baseline.environment.cpuModel} x${baseline.environment.cpuCount}`,
    `${current.environment.cpuModel} x${current.environment.cpuCount}`,
  );
  differ(
    "PostgreSQL",
    baseline.environment.postgres,
    current.environment.postgres,
  );
  differ("Browser", baseline.environment.browser, current.environment.browser);
  differ(
    "Measured runs",
    baseline.config.measuredRuns,
    current.config.measuredRuns,
  );
  return warnings;
}

function latestPerSuite(
  files: ResultsFile[],
  role: string,
  notes: string[],
): Map<string, ResultsFile> {
  const bySuite = new Map<string, ResultsFile>();
  for (const file of files) {
    const existing = bySuite.get(file.suite);
    const [newer, older] =
      existing && Date.parse(existing.startedAt) > Date.parse(file.startedAt)
        ? [existing, file]
        : [file, existing];
    bySuite.set(file.suite, newer);
    if (older) {
      notes.push(
        `Ignored an older ${role} file for suite "${file.suite}" (started ${older.startedAt}).`,
      );
    }
  }
  return bySuite;
}

function runInfo(file: ResultsFile): RunInfo {
  const { environment } = file;
  return {
    commit: file.studio.commit,
    startedAt: file.startedAt,
    dataset: datasetLabel(file),
    runner: environment.runner ?? environment.cpuModel,
    cpu: `${environment.cpuModel} x${environment.cpuCount}`,
    ci: environment.ci,
    machine: [
      environment.os,
      `${environment.cpuModel} x${environment.cpuCount}`,
      `${environment.memoryMb} MB`,
      `PostgreSQL ${environment.postgres ?? "unknown"}`,
    ].join(", "),
  };
}

function datasetLabel({ datasets }: ResultsFile) {
  const labels = datasets.map((dataset) => {
    const size = [
      dataset.rows === undefined ? null : `${dataset.rows} rows`,
      dataset.tables === undefined
        ? null
        : `${dataset.tables} ${dataset.tables === 1 ? "table" : "tables"}`,
      dataset.scale === undefined ? null : `scale ${dataset.scale}`,
    ].filter(Boolean);
    return size.length ? `${dataset.name} (${size.join(", ")})` : dataset.name;
  });
  return labels.join(", ") || "no dataset";
}

/** Where each dataset came from, which can change with its name kept. */
function datasetSources({ datasets }: ResultsFile) {
  return (
    datasets
      .filter((dataset) => dataset.source !== undefined)
      .map((dataset) => `${dataset.name}: ${dataset.source}`)
      .join("; ") || "none recorded"
  );
}

function sumCounts(
  parts: Partial<Record<CountKey, number>>[],
): Record<CountKey, number> {
  const counts = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0])) as Record<
    CountKey,
    number
  >;
  for (const part of parts) {
    for (const key of COUNT_KEYS) counts[key] += part[key] ?? 0;
  }
  return counts;
}
