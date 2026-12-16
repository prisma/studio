// Compares two results files metric by metric. Deterministic metrics (rows,
// bytes, counts) are flagged as changed on any difference, in either direction,
// and so is a query plan whose node types differ from the baseline's.
// Timings are lower-is-better and flagged only when the median moves by more
// than the larger of a relative tolerance and an absolute floor, so
// sub-millisecond noise on tiny numbers never flaps.

import type { Metric, MetricKind, MetricUnit, ResultsFile } from "./results.ts";

export interface Tolerance {
  /** Fraction of the baseline median, for example 0.2 for 20 %. */
  relative: number;
  /** Floor in the metric's own unit (ms for timings). */
  absolute: number;
}

export const DEFAULT_TOLERANCE: Tolerance = { relative: 0.2, absolute: 5 };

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
  baseline: { median: number; p95: number } | null;
  current: { median: number; p95: number } | null;
  /** current median minus baseline median. */
  delta: number | null;
  /** Largest change that is still "unchanged". */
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
  ci: boolean;
}

export interface SuiteComparison {
  suite: string;
  baseline: RunInfo | null;
  current: RunInfo;
  warnings: string[];
  counts: Record<CountKey, number>;
  metrics: MetricComparison[];
}

export interface Comparison {
  schemaVersion: 1;
  tolerance: Tolerance;
  counts: Record<CountKey, number>;
  notes: string[];
  suites: SuiteComparison[];
}

export function compareRuns(
  baselines: ResultsFile[],
  currents: ResultsFile[],
  tolerance: Tolerance = DEFAULT_TOLERANCE,
): Comparison {
  const notes: string[] = [];
  const baselineBySuite = latestPerSuite(baselines, "baseline", notes);
  const currentBySuite = latestPerSuite(currents, "current", notes);

  for (const [suite, baseline] of baselineBySuite) {
    if (!baseline.environment.ci) {
      throw new Error(
        `The ${suite} baseline (${baseline.studio.commit}, ${baseline.startedAt}) was not recorded on CI. Baselines must come from the bench workflow on GitHub Actions, never from a laptop.`,
      );
    }
    if (!currentBySuite.has(suite)) {
      notes.push(`Suite "${suite}" has a baseline but did not run.`);
    }
  }

  const suites = [...currentBySuite.values()].map((current) =>
    compareSuite(
      baselineBySuite.get(current.suite) ?? null,
      current,
      tolerance,
    ),
  );

  return {
    schemaVersion: 1,
    tolerance,
    counts: sumCounts(suites.map((suite) => suite.counts)),
    notes,
    suites,
  };
}

function compareSuite(
  baseline: ResultsFile | null,
  current: ResultsFile,
  tolerance: Tolerance,
): SuiteComparison {
  const warnings = baseline ? describeDifferences(baseline, current) : [];
  if (!baseline) {
    warnings.push(
      `No baseline for suite "${current.suite}" yet, so every metric is new. See "Updating the baseline" in Architecture/benchmark.md.`,
    );
  }

  const baselineMetrics = new Map(baseline?.metrics.map((m) => [m.id, m]));
  const metrics = current.metrics.map((metric) =>
    compareMetric(baselineMetrics.get(metric.id) ?? null, metric, tolerance),
  );
  const currentIds = new Set(current.metrics.map((m) => m.id));
  for (const metric of baseline?.metrics ?? []) {
    if (!currentIds.has(metric.id)) {
      metrics.push(compareMetric(metric, null, tolerance));
    }
  }

  return {
    suite: current.suite,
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
    baseline: usable && { median: usable.median, p95: usable.p95 },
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
  const allowed = Math.max(
    tolerance.relative * usable.median,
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

function describeDifferences(baseline: ResultsFile, current: ResultsFile) {
  const warnings: string[] = [];
  const differ = (what: string, before: unknown, after: unknown) => {
    if (before !== after) {
      warnings.push(
        `${what} differs: baseline ${String(before)}, current ${String(after)}.`,
      );
    }
  };
  if (!current.environment.ci) {
    warnings.push(
      "The current results were not recorded on CI, so their timings can't be compared with a CI baseline. Only deterministic metrics are meaningful.",
    );
  }
  differ("Dataset", datasetLabel(baseline), datasetLabel(current));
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
  return {
    commit: file.studio.commit,
    startedAt: file.startedAt,
    dataset: datasetLabel(file),
    runner: file.environment.runner ?? file.environment.cpuModel,
    ci: file.environment.ci,
  };
}

function datasetLabel({ datasets }: ResultsFile) {
  const labels = datasets.map((dataset) => {
    const size = [
      dataset.rows === undefined ? null : `${dataset.rows} rows`,
      dataset.scale === undefined ? null : `scale ${dataset.scale}`,
    ].filter(Boolean);
    return size.length ? `${dataset.name} (${size.join(", ")})` : dataset.name;
  });
  return labels.join(", ") || "no dataset";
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
