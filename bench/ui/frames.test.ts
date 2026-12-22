import { describe, expect, it } from "vitest";

import {
  FRAME_BUDGET_MS,
  frameStats,
  isSlowFrame,
  refreshIntervalFromFrames,
} from "./frames";

const hz = (rate: number) => 1000 / rate;

describe("isSlowFrame", () => {
  // A frame lasts a whole number of display refreshes. Timestamps in the
  // page vary by about ±2 ms around that (measured on macOS), so each
  // duration is rounded to whole refreshes before it is compared with a
  // 60 fps frame.
  it.each<[string, number, number, boolean]>([
    ["60 Hz, one refresh, exactly 16.7 ms", 60, FRAME_BUDGET_MS, false],
    ["60 Hz, one refresh read 2 ms late", 60, FRAME_BUDGET_MS + 2, false],
    ["60 Hz, one refresh read 2 ms early", 60, FRAME_BUDGET_MS - 2, false],
    ["60 Hz, two refreshes", 60, 2 * hz(60), true],
    ["60 Hz, two refreshes read 2 ms early", 60, 2 * hz(60) - 2, true],
    ["72 Hz, one refresh", 72, hz(72), false],
    ["72 Hz, one refresh read 2 ms late", 72, hz(72) + 2, false],
    ["72 Hz, a reading on the 16.7 ms line", 72, FRAME_BUDGET_MS, false],
    ["72 Hz, two refreshes", 72, 2 * hz(72), true],
    ["120 Hz, one refresh", 120, hz(120), false],
    ["120 Hz, two refreshes, exactly 16.7 ms", 120, 2 * hz(120), false],
    ["120 Hz, two refreshes read 2 ms late", 120, 2 * hz(120) + 2, false],
    ["120 Hz, three refreshes", 120, 3 * hz(120), true],
    ["144 Hz, two refreshes", 144, 2 * hz(144), false],
    ["144 Hz, a reading on the 16.7 ms line", 144, FRAME_BUDGET_MS, false],
    ["144 Hz, three refreshes", 144, 3 * hz(144), true],
  ])("%s: slow is %s", (_, rate, durationMs, slow) => {
    expect(isSlowFrame(durationMs, hz(rate))).toBe(slow);
  });

  it("counts a frame as slow only when it spanned more refreshes than fit in 16.7 ms, where the raw 16.7 ms line misfires at 60 Hz", () => {
    const onTimeButLate = FRAME_BUDGET_MS + 1.5;

    expect(onTimeButLate).toBeGreaterThan(16.7);
    expect(isSlowFrame(onTimeButLate, hz(60))).toBe(false);
  });

  it("allows for a measured refresh interval that is slightly off", () => {
    // 120 Hz measured as 8.4 ms instead of 8.33: two refreshes still fit.
    expect(isSlowFrame(2 * 8.4, 8.4)).toBe(false);
    expect(isSlowFrame(3 * 8.4, 8.4)).toBe(true);
    // 60 Hz measured as 16.9 ms.
    expect(isSlowFrame(16.9, 16.9)).toBe(false);
  });

  it("counts every frame as slow once a refresh takes longer than 17.5 ms, below about 57 Hz", () => {
    // 59.94 Hz, as many 60 Hz displays run: one refresh still fits.
    expect(isSlowFrame(hz(59.94), hz(59.94))).toBe(false);
    expect(isSlowFrame(17.5, 17.5)).toBe(false);
    expect(isSlowFrame(17.6, 17.6)).toBe(true);
    expect(isSlowFrame(hz(50), hz(50))).toBe(true);
  });

  it.each([0, -16.7, NaN, Infinity])(
    "refuses a refresh interval of %s ms",
    (refreshIntervalMs) => {
      expect(() => isSlowFrame(33, refreshIntervalMs)).toThrow(
        /refresh interval must be a finite number over 0/,
      );
    },
  );
});

describe("refreshIntervalFromFrames", () => {
  it("is the median gap between frame timestamps, so one late frame doesn't move it", () => {
    const frames = [0, 13.9, 26.6, 41.7, 55.5, 120, 133.9, 147.8];

    expect(refreshIntervalFromFrames(frames)).toBeCloseTo(13.9, 1);
  });

  it("refuses fewer than two frames", () => {
    expect(() => refreshIntervalFromFrames([5])).toThrow(/at least two/);
  });

  it("refuses frames that all carry the same timestamp", () => {
    expect(() => refreshIntervalFromFrames([100, 100, 100])).toThrow(
      /refresh interval must be a finite number over 0/,
    );
  });
});

describe("frameStats", () => {
  it("reports the p95 frame time, the longest frame and the percent of slow frames", () => {
    // 72 Hz: 18 frames on time (with jitter), one two-refresh frame and one
    // four-refresh frame.
    const durations = [
      ...Array.from({ length: 18 }, (_, index) => hz(72) + (index % 3) - 1),
      2 * hz(72),
      4 * hz(72),
    ];

    const stats = frameStats(durations, hz(72));

    expect(stats.frames).toBe(20);
    expect(stats.longestMs).toBeCloseTo(4 * hz(72), 5);
    expect(stats.p95Ms).toBeCloseTo(2 * hz(72), 5);
    expect(stats.slowPercent).toBe(10);
  });

  it("refuses a window without frames, rather than report a smooth one", () => {
    expect(() => frameStats([], hz(60))).toThrow(/No frames/);
  });
});
