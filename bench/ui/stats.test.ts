import { describe, expect, it } from "vitest";

import { blockingTimeMs, LONG_TASK_THRESHOLD_MS, roundMs } from "./stats";

describe("blockingTimeMs", () => {
  it("counts only the part of each task over 50 ms", () => {
    expect(LONG_TASK_THRESHOLD_MS).toBe(50);
    expect(blockingTimeMs([30, 50, 51, 130])).toBe(81);
  });

  it("is 0 with no tasks", () => {
    expect(blockingTimeMs([])).toBe(0);
  });
});

describe("roundMs", () => {
  it("rounds to 0.1 ms", () => {
    expect(roundMs(12.345)).toBe(12.3);
    expect(roundMs(12.35)).toBe(12.4);
    expect(roundMs(0.04)).toBe(0);
  });
});
