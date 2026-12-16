import { describe, expect, it } from "vitest";

import { measureRuns, summarizeSamples } from "./stats";

describe("summarizeSamples", () => {
  it("takes the middle value of an odd number of samples", () => {
    expect(summarizeSamples([5, 1, 3])).toEqual({
      median: 3,
      p95: 5,
      min: 1,
      max: 5,
    });
  });

  it("averages the two middle values of an even number of samples", () => {
    expect(summarizeSamples([4, 1, 3, 2]).median).toBe(2.5);
  });

  it("averages two very large middle values without overflowing", () => {
    expect(summarizeSamples([1e308, 1e308]).median).toBe(1e308);
  });

  it("uses the nearest-rank p95, which is always a measured sample", () => {
    const samples = Array.from({ length: 20 }, (_, index) => index + 1);

    expect(summarizeSamples(samples).p95).toBe(19);
    expect(summarizeSamples(samples.slice(0, 10)).p95).toBe(10);
  });

  it("rejects an empty list and invalid samples", () => {
    expect(() => summarizeSamples([])).toThrow(/empty/);
    expect(() => summarizeSamples([1, Number.NaN])).toThrow(/finite/);
    expect(() => summarizeSamples([-1])).toThrow(/finite/);
  });
});

describe("measureRuns", () => {
  it("runs the warmup runs untimed, then times each measured run", async () => {
    const calls: string[] = [];
    let clock = 0;
    let run = 0;

    const result = await measureRuns(
      () => {
        run += 1;
        calls.push(`run ${run}`);
        clock += run * 10;
        return Promise.resolve(run);
      },
      {
        warmupRuns: 2,
        measuredRuns: 3,
        now: () => clock,
      },
    );

    expect(calls).toEqual(["run 1", "run 2", "run 3", "run 4", "run 5"]);
    expect(result.samples).toEqual([30, 40, 50]);
    expect(result.values).toEqual([3, 4, 5]);
  });

  it("rejects run counts that are not usable", async () => {
    const run = () => Promise.resolve(null);

    await expect(
      measureRuns(run, { warmupRuns: -1, measuredRuns: 1 }),
    ).rejects.toThrow(/warmupRuns/);
    await expect(
      measureRuns(run, { warmupRuns: 0, measuredRuns: 0 }),
    ).rejects.toThrow(/measuredRuns/);
  });
});
