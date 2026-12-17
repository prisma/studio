export interface SampleSummary {
  median: number;
  p95: number;
  min: number;
  max: number;
}

/**
 * Median, nearest-rank p95, min and max of a non-empty list of samples.
 *
 * Nearest-rank p95 is always one of the samples, so it never reports a value
 * that was not measured. With fewer than 20 samples it is the maximum.
 */
export function summarizeSamples(samples: readonly number[]): SampleSummary {
  if (samples.length === 0) {
    throw new Error("Cannot summarize an empty list of samples");
  }

  if (samples.some((sample) => !Number.isFinite(sample) || sample < 0)) {
    throw new Error("Samples must be finite numbers of zero or more");
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[middle]!
      : sorted[middle - 1]! + (sorted[middle]! - sorted[middle - 1]!) / 2;
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!;

  return {
    median,
    p95,
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
  };
}

export interface MeasureOptions {
  warmupRuns: number;
  measuredRuns: number;
  /** Clock in milliseconds. Defaults to `performance.now`. */
  now?: () => number;
}

export interface MeasuredRuns<T> {
  /** Wall time of each measured run, in ms. Warmup runs are not included. */
  samples: number[];
  /** The value each measured run returned, in the same order as `samples`. */
  values: T[];
}

/**
 * Runs `run` `warmupRuns` times without timing it, then `measuredRuns` times
 * with timing. Runs are strictly sequential, so they never compete with each
 * other for the database.
 */
export async function measureRuns<T>(
  run: () => Promise<T>,
  options: MeasureOptions,
): Promise<MeasuredRuns<T>> {
  const { measuredRuns, warmupRuns } = options;
  const now = options.now ?? (() => performance.now());

  if (!Number.isInteger(warmupRuns) || warmupRuns < 0) {
    throw new Error("warmupRuns must be an integer of 0 or more");
  }

  if (!Number.isInteger(measuredRuns) || measuredRuns < 1) {
    throw new Error("measuredRuns must be an integer of 1 or more");
  }

  for (let index = 0; index < warmupRuns; index++) {
    await run();
  }

  const samples: number[] = [];
  const values: T[] = [];

  for (let index = 0; index < measuredRuns; index++) {
    const startedAt = now();
    const value = await run();
    samples.push(Math.max(0, now() - startedAt));
    values.push(value);
  }

  return { samples, values };
}
