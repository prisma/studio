/**
 * Frame statistics for the continuous scroll and held-key scenarios.
 *
 * A frame's duration is the gap between two `requestAnimationFrame`
 * timestamps in the page. A frame always lasts a whole number of display
 * refreshes, but those timestamps vary by about ±2 ms around the refresh
 * (measured on macOS). Compared with 16.7 ms directly, on-time frames on a
 * 60 Hz display would often read as slow. So each duration is first rounded
 * to whole refreshes of the interval measured on the idle page, and a frame
 * is slow when it spanned more refreshes than fit in a 60 fps frame.
 */
import { summarizeSamples } from "../core/stats";

/** One frame at 60 frames per second, the target for scrolling and keys. */
export const FRAME_BUDGET_MS = 1000 / 60;

/**
 * Allowance for error in the measured refresh interval when counting how
 * many refreshes fit in a 60 fps frame. At 120 Hz two refreshes are exactly
 * 16.7 ms, and a 120 Hz display measured at 8.4 ms must still fit two.
 */
const REFRESH_INTERVAL_ALLOWANCE = 0.05;

export interface FrameStats {
  frames: number;
  /** Nearest-rank p95 of the frame durations, in ms. */
  p95Ms: number;
  longestMs: number;
  /** Percent (0 to 100) of frames that were slower than 60 fps. */
  slowPercent: number;
}

/**
 * Counting refreshes of zero or unknown length would report a janky page as
 * smooth, so a refresh interval that can't be real is an error.
 */
function checkRefreshInterval(refreshIntervalMs: number): void {
  if (!Number.isFinite(refreshIntervalMs) || refreshIntervalMs <= 0) {
    throw new Error(
      `The refresh interval must be a finite number over 0, got ${refreshIntervalMs} ms`,
    );
  }
}

/**
 * The display's refresh interval: the median gap between consecutive frame
 * timestamps of an idle page, so an occasional late frame doesn't move it.
 */
export function refreshIntervalFromFrames(
  timestamps: readonly number[],
): number {
  if (timestamps.length < 2) {
    throw new Error("Measuring the refresh interval needs at least two frames");
  }

  const gaps = timestamps
    .slice(1)
    .map((time, index) => time - timestamps[index]!);

  const { median } = summarizeSamples(gaps);

  checkRefreshInterval(median);

  return median;
}

/**
 * Whether a frame of `durationMs` was slower than 60 fps: it spanned more
 * display refreshes than fit in 16.7 ms (17.5 ms with the allowance, so a
 * 59.94 Hz display still fits one). With a refresh interval over 17.5 ms,
 * below about 57 Hz, none fits, so every frame is slow.
 */
export function isSlowFrame(
  durationMs: number,
  refreshIntervalMs: number,
): boolean {
  checkRefreshInterval(refreshIntervalMs);

  const refreshes = Math.max(1, Math.round(durationMs / refreshIntervalMs));
  const refreshesPerBudget = Math.floor(
    (FRAME_BUDGET_MS * (1 + REFRESH_INTERVAL_ALLOWANCE)) / refreshIntervalMs,
  );

  return refreshes > refreshesPerBudget;
}

export function frameStats(
  durationsMs: readonly number[],
  refreshIntervalMs: number,
): FrameStats {
  if (durationsMs.length === 0) {
    throw new Error("No frames were painted while the input was sent");
  }

  const { max, p95 } = summarizeSamples(durationsMs);
  const slow = durationsMs.filter((duration) =>
    isSlowFrame(duration, refreshIntervalMs),
  ).length;

  return {
    frames: durationsMs.length,
    longestMs: max,
    p95Ms: p95,
    slowPercent: (slow / durationsMs.length) * 100,
  };
}
