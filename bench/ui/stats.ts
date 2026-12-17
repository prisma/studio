/** Long tasks only block input for the part over this many milliseconds. */
export const LONG_TASK_THRESHOLD_MS = 50;

/**
 * Total blocking time of a list of main-thread tasks, as Lighthouse and the
 * Web Vitals definition compute it: the sum of each task's time over 50 ms.
 */
export function blockingTimeMs(taskDurationsMs: readonly number[]): number {
  let total = 0;

  for (const duration of taskDurationsMs) {
    total += Math.max(0, duration - LONG_TASK_THRESHOLD_MS);
  }

  return total;
}

/** Rounds to 0.1 ms, so results files stay readable and diffable. */
export function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}
