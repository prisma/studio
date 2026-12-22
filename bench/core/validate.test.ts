import { describe, expect, it } from "vitest";

import type { BenchResults } from "./format";
import { createSampleResults } from "./sample-results";
import { validateResults } from "./validate";

type Mutation = (results: BenchResults) => unknown;

const sampleTiming = createSampleResults().metrics[0]!;
const withMetric =
  (patch: Record<string, unknown>): Mutation =>
  (results) => ({
    ...results,
    metrics: [{ ...sampleTiming, ...patch }],
  });
const withEnvironment =
  (patch: Record<string, unknown>): Mutation =>
  (results) => ({
    ...results,
    environment: { ...results.environment, ...patch },
  });
const withDataset =
  (patch: Record<string, unknown>): Mutation =>
  (results) => ({
    ...results,
    datasets: [{ ...results.datasets[0], ...patch }],
  });

describe("validateResults", () => {
  it("checks a metric with 200,000 samples without running out of stack", () => {
    const samples = Array.from({ length: 200_000 }, () => 0);
    const result = validateResults(
      withMetric({ samples, median: 0, p95: 0, min: 0, max: 0 })(
        createSampleResults(),
      ),
    );

    expect(result.valid).toBe(true);
  });

  it("accepts a valid results file", () => {
    expect(validateResults(createSampleResults())).toMatchObject({
      valid: true,
    });
  });

  it("rejects another schema version, unknown fields and bad units", () => {
    const sample = createSampleResults();

    expect(validateResults({ ...sample, schemaVersion: 2 }).valid).toBe(false);
    expect(validateResults({ ...sample, extra: true }).valid).toBe(false);
    expect(
      validateResults({
        ...sample,
        metrics: [{ ...sample.metrics[0]!, unit: "seconds" }],
      }).valid,
    ).toBe(false);
  });

  it("accepts a timing metric in percent, from 0 to 100", () => {
    const result = validateResults(
      withMetric({
        unit: "percent",
        samples: [0, 42.9, 100],
        median: 42.9,
        p95: 100,
        min: 0,
        max: 100,
      })(createSampleResults()),
    );

    expect(result).toMatchObject({ valid: true });
  });

  it("still accepts a results file written before the percent unit existed", () => {
    // A v1 file as the format stood before `percent`: every unit and kind it
    // allowed, plus details. Adding a unit must not invalidate it.
    const before = {
      schemaVersion: 1,
      suite: "ui",
      target: { kind: "local", label: "local production build" },
      studio: {
        version: "0.38.0",
        commit: "d5d90f8c5b3f1e0a2c4d6e8f0a1b2c3d4e5f6a7b",
      },
      environment: {
        os: "Darwin 27.2.0 arm64",
        cpuModel: "Apple M1",
        cpuCount: 8,
        memoryMb: 17_180,
        node: "24.13.0",
        bun: "1.3.4",
        postgres: "17.12",
        browser: "Chromium 148.0.7778.5",
        ci: false,
      },
      datasets: [{ name: "wide", rows: 1_000, tables: 1, scale: 0.01 }],
      startedAt: "2026-12-17T10:00:00.000Z",
      config: { warmupRuns: 1, measuredRuns: 2 },
      metrics: [
        {
          id: "ui.grid.scroll-y.r500.step-latency",
          scenario: "grid.scroll-y.r500",
          dataset: "wide",
          unit: "ms",
          kind: "timing",
          samples: [9.1, 12.4],
          median: 10.8,
          p95: 12.4,
          min: 9.1,
          max: 12.4,
          details: {
            budget: { max: 100, over: false, reason: "RAIL", statistic: "p95" },
          },
        },
        {
          id: "ui.grid.scroll-y.r500.dom-nodes",
          scenario: "grid.scroll-y.r500",
          dataset: "wide",
          unit: "count",
          kind: "deterministic",
          samples: [4_210, 4_210],
          median: 4_210,
          p95: 4_210,
          min: 4_210,
          max: 4_210,
        },
        {
          id: "ui.bundle",
          scenario: "bundle",
          unit: "bytes",
          kind: "deterministic",
          samples: [2_345_678],
          median: 2_345_678,
          p95: 2_345_678,
          min: 2_345_678,
          max: 2_345_678,
        },
      ],
    };

    expect(validateResults(before)).toMatchObject({ valid: true });
  });

  it("rejects metric ids that are not dotted lowercase segments", () => {
    const sample = createSampleResults();

    for (const id of ["data", "data.Page", "data..page", "page.first"]) {
      expect(
        validateResults({
          ...sample,
          metrics: [{ ...sample.metrics[0]!, id }],
        }).valid,
      ).toBe(false);
    }
  });

  it("rejects empty samples and timestamps that are not UTC", () => {
    const sample = createSampleResults();

    expect(
      validateResults({
        ...sample,
        metrics: [{ ...sample.metrics[0]!, samples: [] }],
      }).valid,
    ).toBe(false);
    expect(
      validateResults({ ...sample, startedAt: "2026-12-15T22:30:14+01:00" })
        .valid,
    ).toBe(false);
  });

  it("rejects duplicate ids, ids from another suite and unknown datasets", () => {
    const sample = createSampleResults();
    const [timing] = sample.metrics;

    expect(validateResults({ ...sample, metrics: [timing!, timing!] })).toEqual(
      {
        valid: false,
        errors: ["metric id data.page.first.rows5m appears more than once"],
      },
    );
    expect(
      validateResults({ ...sample, suite: "ui", metrics: [timing!] }),
    ).toEqual({
      valid: false,
      errors: [
        'metric id data.page.first.rows5m must start with the suite "ui."',
      ],
    });
    expect(
      validateResults({
        ...sample,
        metrics: [{ ...timing!, dataset: "tpch-lineitem" }],
      }),
    ).toEqual({
      valid: false,
      errors: [
        'metric data.page.first.rows5m refers to dataset "tpch-lineitem", which is not listed in datasets',
      ],
    });
  });

  it.each<[string, Mutation, RegExp]>([
    [
      "an unknown target kind",
      (r) => ({ ...r, target: { kind: "staging", label: "x" } }),
      /\/target\/kind must be equal to one of the allowed values/,
    ],
    [
      "an empty target label",
      (r) => ({ ...r, target: { kind: "local", label: "" } }),
      /\/target\/label must NOT have fewer than 1 characters/,
    ],
    [
      "a missing environment field",
      (r) => {
        const { cpuModel: _, ...environment } = r.environment;
        return { ...r, environment };
      },
      /\/environment must have required property 'cpuModel'/,
    ],
    [
      "an unknown environment field",
      withEnvironment({ hostname: "mac-mini" }),
      /\/environment must NOT have additional properties: hostname/,
    ],
    [
      "zero CPUs",
      withEnvironment({ cpuCount: 0 }),
      /\/environment\/cpuCount must be >= 1/,
    ],
    [
      "a fractional CPU count",
      withEnvironment({ cpuCount: 1.5 }),
      /\/environment\/cpuCount must be integer/,
    ],
    [
      "memory in fractional MB",
      withEnvironment({ memoryMb: 17.2 }),
      /\/environment\/memoryMb must be integer/,
    ],
    [
      "a dataset name with capitals",
      withDataset({ name: "Rows5m" }),
      /\/datasets\/0\/name must match pattern/,
    ],
    [
      "negative dataset rows",
      withDataset({ rows: -1 }),
      /\/datasets\/0\/rows must be >= 0/,
    ],
    [
      "negative table count",
      withDataset({ tables: -1 }),
      /\/datasets\/0\/tables must be >= 0/,
    ],
    [
      "a zero scale",
      withDataset({ scale: 0 }),
      /\/datasets\/0\/scale must be > 0/,
    ],
    [
      "negative warmup runs",
      (r) => ({ ...r, config: { warmupRuns: -1, measuredRuns: 3 } }),
      /\/config\/warmupRuns must be >= 0/,
    ],
    [
      "zero measured runs",
      (r) => ({ ...r, config: { warmupRuns: 0, measuredRuns: 0 } }),
      /\/config\/measuredRuns must be >= 1/,
    ],
    [
      "an unknown metric kind",
      withMetric({ kind: "estimate" }),
      /\/metrics\/0\/kind must be equal to one of the allowed values/,
    ],
    [
      "a negative sample",
      withMetric({ samples: [-1, 2, 3], min: -1 }),
      /\/metrics\/0\/samples\/0 must be >= 0/,
    ],
    [
      "a negative median",
      withMetric({ median: -1 }),
      /\/metrics\/0\/median must be >= 0/,
    ],
    [
      "an empty scenario",
      withMetric({ scenario: "" }),
      /\/metrics\/0\/scenario must NOT have fewer than 1 characters/,
    ],
  ])("rejects %s and names the field", (_, mutate, message) => {
    const result = validateResults(mutate(createSampleResults()));

    expect(result.valid).toBe(false);
    expect(result.valid ? [] : result.errors.join("\n")).toMatch(message);
  });

  it.each<[string, Mutation, string]>([
    [
      "a min that is not the smallest sample",
      withMetric({ min: 50 }),
      "metric data.page.first.rows5m: min 50 is not the smallest sample (2990.1)",
    ],
    [
      "a max that is not the largest sample",
      withMetric({ max: 2 }),
      "metric data.page.first.rows5m: max 2 is not the largest sample (3010.4)",
    ],
    [
      "a median outside the samples",
      withMetric({ median: 999 }),
      "metric data.page.first.rows5m: median 999 is outside the samples (2990.1 to 3010.4)",
    ],
    [
      "a p95 outside the samples",
      withMetric({ p95: 4000 }),
      "metric data.page.first.rows5m: p95 4000 is outside the samples (2990.1 to 3010.4)",
    ],
    [
      "a p95 below the median",
      withMetric({ p95: 2990.1 }),
      "metric data.page.first.rows5m: p95 2990.1 is below the median 3002.7",
    ],
    [
      "a dataset listed twice",
      (r) => ({ ...r, datasets: [r.datasets[0], r.datasets[0]] }),
      'dataset "rows5m" is listed more than once',
    ],
    [
      "a timing metric in bytes",
      withMetric({ unit: "bytes" }),
      "metric data.page.first.rows5m: a timing metric must be in ms or percent, not bytes",
    ],
    [
      "a percent above 100",
      withMetric({
        unit: "percent",
        samples: [42.9, 100.1],
        median: 71.5,
        p95: 100.1,
        min: 42.9,
        max: 100.1,
      }),
      "metric data.page.first.rows5m: a percent must be from 0 to 100, not 100.1",
    ],
    [
      "a startedAt that is not a real time",
      (r) => ({ ...r, startedAt: "2026-99-99T99:99:99Z" }),
      "startedAt 2026-99-99T99:99:99Z is not a real UTC time",
    ],
    [
      "a startedAt on a day that does not exist",
      (r) => ({ ...r, startedAt: "2026-02-30T10:00:00Z" }),
      "startedAt 2026-02-30T10:00:00Z is not a real UTC time",
    ],
  ])("rejects %s", (_, mutate, message) => {
    expect(validateResults(mutate(createSampleResults()))).toEqual({
      valid: false,
      errors: [message],
    });
  });
});
