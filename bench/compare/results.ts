// The parts of a results file (format v1) that the comparison reads, and a
// parser that rejects files it can't compare with a message naming the field.

export type MetricUnit = "ms" | "bytes" | "count" | "percent";
export type MetricKind = "timing" | "deterministic";

export interface Metric {
  id: string;
  scenario: string;
  unit: MetricUnit;
  kind: MetricKind;
  median: number;
  p95: number;
  /** Set when the scenario failed; its numbers then mean nothing. */
  error?: string;
  /**
   * Only the part of `details` the comparison reads: the node types of the
   * scenario's query plans, sorted and without duplicates.
   */
  details?: { planNodeTypes: string[] };
}

export interface Dataset {
  name: string;
  rows?: number;
  tables?: number;
  scale?: number;
  source?: string;
}

export interface ResultsFile {
  schemaVersion: 1;
  suite: string;
  target: { kind: string; label: string };
  studio: { version: string; commit: string };
  environment: {
    os: string;
    cpuModel: string;
    cpuCount: number;
    memoryMb: number;
    postgres?: string;
    browser?: string;
    ci: boolean;
    runner?: string;
  };
  datasets: Dataset[];
  startedAt: string;
  config: { warmupRuns: number; measuredRuns: number };
  metrics: Metric[];
}

const UNITS: readonly string[] = ["ms", "bytes", "count", "percent"];
const KINDS: readonly string[] = ["timing", "deterministic"];

export function parseResultsFile(value: unknown, source: string): ResultsFile {
  const fail = (path: string, expected: string): never => {
    throw new Error(`${source}: ${path} must be ${expected}`);
  };
  const object = (v: unknown, path: string): Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : fail(path, "an object");
  const string = (v: unknown, path: string): string =>
    typeof v === "string" && v.length > 0 ? v : fail(path, "a string");
  const number = (v: unknown, path: string): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fail(path, "a number");

  const optionalString = (v: unknown, path: string) =>
    v === undefined ? undefined : string(v, path);
  const optionalNumber = (v: unknown, path: string) =>
    v === undefined ? undefined : number(v, path);
  const stringSet = (v: unknown, path: string): string[] =>
    Array.isArray(v) && v.every((item) => typeof item === "string")
      ? [...new Set(v)].sort()
      : fail(path, "an array of strings");

  const root = object(value, "file");
  if (root.schemaVersion !== 1) fail("schemaVersion", "1");
  const target = object(root.target, "target");
  const studio = object(root.studio, "studio");
  const environment = object(root.environment, "environment");
  const config = object(root.config, "config");
  if (typeof environment.ci !== "boolean") fail("environment.ci", "a boolean");
  // The suite names a file in the baseline folder, so keep it a plain name.
  const suite = string(root.suite, "suite");
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(suite)) {
    fail("suite", "lowercase a-z, 0-9 and single hyphens");
  }
  if (!Array.isArray(root.metrics)) fail("metrics", "an array");
  if (!Array.isArray(root.datasets)) fail("datasets", "an array");

  const seen = new Set<string>();
  const metrics = (root.metrics as unknown[]).map((raw, index) => {
    const path = `metrics[${index}]`;
    const metric = object(raw, path);
    const id = string(metric.id, `${path}.id`);
    if (seen.has(id)) fail(`${path}.id`, `unique (duplicate "${id}")`);
    seen.add(id);
    const unit = string(metric.unit, `${path}.unit`);
    if (!UNITS.includes(unit)) fail(`${path}.unit`, UNITS.join(" | "));
    const kind = string(metric.kind, `${path}.kind`);
    if (!KINDS.includes(kind)) fail(`${path}.kind`, KINDS.join(" | "));
    const details =
      metric.details === undefined
        ? {}
        : object(metric.details, `${path}.details`);
    const planNodeTypes =
      details.planNodeTypes === undefined
        ? undefined
        : stringSet(details.planNodeTypes, `${path}.details.planNodeTypes`);
    return {
      id,
      scenario: string(metric.scenario, `${path}.scenario`),
      unit: unit as MetricUnit,
      kind: kind as MetricKind,
      median: number(metric.median, `${path}.median`),
      p95: number(metric.p95, `${path}.p95`),
      error: optionalString(metric.error, `${path}.error`),
      ...(planNodeTypes ? { details: { planNodeTypes } } : {}),
    };
  });

  return {
    schemaVersion: 1,
    suite,
    target: {
      kind: string(target.kind, "target.kind"),
      label: string(target.label, "target.label"),
    },
    studio: {
      version: string(studio.version, "studio.version"),
      commit: string(studio.commit, "studio.commit"),
    },
    environment: {
      os: string(environment.os, "environment.os"),
      cpuModel: string(environment.cpuModel, "environment.cpuModel"),
      cpuCount: number(environment.cpuCount, "environment.cpuCount"),
      memoryMb: number(environment.memoryMb, "environment.memoryMb"),
      postgres: optionalString(environment.postgres, "environment.postgres"),
      browser: optionalString(environment.browser, "environment.browser"),
      ci: environment.ci as boolean,
      runner: optionalString(environment.runner, "environment.runner"),
    },
    datasets: (root.datasets as unknown[]).map((raw, index) => {
      const path = `datasets[${index}]`;
      const dataset = object(raw, path);
      return {
        name: string(dataset.name, `${path}.name`),
        rows: optionalNumber(dataset.rows, `${path}.rows`),
        tables: optionalNumber(dataset.tables, `${path}.tables`),
        scale: optionalNumber(dataset.scale, `${path}.scale`),
        source: optionalString(dataset.source, `${path}.source`),
      };
    }),
    startedAt: string(root.startedAt, "startedAt"),
    config: {
      warmupRuns: number(config.warmupRuns, "config.warmupRuns"),
      measuredRuns: number(config.measuredRuns, "config.measuredRuns"),
    },
    metrics,
  };
}
