import type { BenchResults } from "./format";

/** A small valid results file, for tests of code that reads results. */
export function createSampleResults(
  overrides: Partial<BenchResults> = {},
): BenchResults {
  return {
    schemaVersion: 1,
    suite: "data",
    target: { kind: "local", label: "PostgreSQL 17.12 (embedded)" },
    studio: {
      version: "0.38.0",
      commit: "0dc3dd55768d652220d5732bae2d2c8409c11531",
    },
    environment: {
      os: "Darwin 27.2.0 arm64",
      cpuModel: "Apple M1",
      cpuCount: 8,
      memoryMb: 17_180,
      node: "24.13.0",
      postgres: "17.12",
      ci: false,
    },
    datasets: [{ name: "rows5m", rows: 5_000_000, scale: 1 }],
    startedAt: "2026-12-15T21:30:14.530Z",
    config: { warmupRuns: 2, measuredRuns: 3 },
    metrics: [
      {
        id: "data.page.first.rows5m",
        scenario: "page.first",
        dataset: "rows5m",
        unit: "ms",
        kind: "timing",
        samples: [3010.4, 2990.1, 3002.7],
        median: 3002.7,
        p95: 3010.4,
        min: 2990.1,
        max: 3010.4,
      },
      {
        id: "data.page.first.rows5m.bytes",
        scenario: "page.first",
        dataset: "rows5m",
        unit: "bytes",
        kind: "deterministic",
        samples: [8_450, 8_450, 8_450],
        median: 8_450,
        p95: 8_450,
        min: 8_450,
        max: 8_450,
      },
    ],
    ...overrides,
  };
}
