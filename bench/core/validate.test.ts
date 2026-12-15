import { describe, expect, it } from "vitest";

import { createSampleResults } from "./sample-results";
import { validateResults } from "./validate";

describe("validateResults", () => {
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
});
