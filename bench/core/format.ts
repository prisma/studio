/**
 * Results format v1 for every Studio benchmark suite.
 *
 * `results.schema.json` next to this file is the machine-readable source of
 * truth; these types mirror it. Metric ids are a public contract: renaming one
 * is a breaking change and bumps `schemaVersion`.
 */

export const RESULTS_SCHEMA_VERSION = 1;

export type BenchSuite = "data" | "ui";

export type BenchTargetKind = "local" | "console" | "supabase";

/**
 * `percent` is a share from 0 to 100, for example the share of frames that
 * took longer than 16.7 ms.
 */
export type MetricUnit = "ms" | "bytes" | "count" | "percent";

/**
 * `timing` metrics vary from run to run, in ms or as a percent. Lower is
 * better. `deterministic` metrics (rows, bytes, query counts, buffers) should
 * be identical on every run of the same code and data, so any change in them
 * is a real change.
 */
export type MetricKind = "timing" | "deterministic";

export interface BenchTarget {
  kind: BenchTargetKind;
  label: string;
}

export interface StudioInfo {
  /** `version` from package.json. */
  version: string;
  /** Git commit, with a `-dirty` suffix when tracked files had local changes. */
  commit: string;
}

export interface BenchEnvironment {
  os: string;
  cpuModel: string;
  cpuCount: number;
  /** Total memory in MB (10^6 bytes). */
  memoryMb: number;
  /** Node.js version, or the version Bun reports for Node compatibility. */
  node: string;
  bun?: string;
  postgres?: string;
  browser?: string;
  ci: boolean;
  runner?: string;
}

export interface DatasetInfo {
  /** Stable key that metrics refer to in `BenchMetric.dataset`. */
  name: string;
  /** Rows in the dataset's main table. */
  rows?: number;
  /** Number of tables the dataset creates. */
  tables?: number;
  /** The `--scale` the dataset was generated at. 1 is the full size. */
  scale?: number;
  /** Where the data comes from, for example "derived from TPC-H". */
  source?: string;
}

export interface BenchMetric {
  /**
   * Stable dotted id, starting with the suite, for example
   * `data.page.first.rows5m`. A deterministic metric that belongs to a
   * timing metric uses the timing id plus one segment, for example
   * `data.page.first.rows5m.bytes`.
   */
  id: string;
  scenario: string;
  /** `name` of the dataset in `BenchResults.datasets` this metric ran on. */
  dataset?: string;
  unit: MetricUnit;
  kind: MetricKind;
  samples: number[];
  median: number;
  p95: number;
  min: number;
  max: number;
  /** Set when the scenario failed, for example a search that timed out. */
  error?: string;
  details?: Record<string, unknown>;
}

export interface BenchResults {
  schemaVersion: typeof RESULTS_SCHEMA_VERSION;
  suite: BenchSuite;
  target: BenchTarget;
  studio: StudioInfo;
  environment: BenchEnvironment;
  datasets: DatasetInfo[];
  /** ISO 8601 UTC. */
  startedAt: string;
  config: {
    warmupRuns: number;
    measuredRuns: number;
  };
  metrics: BenchMetric[];
}
