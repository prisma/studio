import { describe, expect, it } from "vitest";

import { projectActivityRetrySchedule } from "./retry-schedule";

const BASE = Date.parse("2026-11-24T00:00:00.000Z");

describe("projectActivityRetrySchedule", () => {
  it("projects exponential backoff retries up to maximumAttempts", () => {
    const result = projectActivityRetrySchedule({
      attempt: 2,
      maximumAttempts: 5,
      nextAttemptIso: new Date(BASE + 6_000).toISOString(),
      nowMs: BASE,
      policy: {
        backoffCoefficient: 2,
        initialIntervalMs: 5_000,
        maximumAttempts: 5,
        maximumIntervalMs: 15_000,
        scheduleToCloseTimeoutMs: 300_000,
      },
      scheduledTimeIso: new Date(BASE - 10_000).toISOString(),
      state: "Scheduled",
    });

    // Attempt 2 is scheduled in 6s, then 3 (+10s), 4 (+15s capped), 5 (+15s capped).
    expect(result.upcoming.map((u) => u.attempt)).toEqual([2, 3, 4, 5]);
    expect(result.upcoming.map((u) => u.intervalMs)).toEqual([
      6_000, 10_000, 15_000, 15_000,
    ]);
    // Only the first scheduled attempt is server-supplied; later retries are conditional estimates.
    expect(result.upcoming[0]?.isEstimated).toBeUndefined();
    expect(result.upcoming.slice(1).every((u) => u.isEstimated)).toBe(true);
    expect(result.upcoming.at(-1)?.isFinal).toBe(true);
    expect(result.givesUpReason).toBe("max-attempts");
    expect(result.givesUpAtMs).toBeUndefined();
    expect(result.remainingAttempts).toBe(4);
    expect(result.nextAttemptInMs).toBe(6_000);
    expect(result.budgets).toHaveLength(1);
    expect(result.budgets[0]?.label).toBe("Schedule-to-Close");
    expect(result.budgets[0]?.leftMs).toBe(290_000);
  });

  it("keeps a Scheduled attempt pending when due now, overdue, or missing nextAttemptIso", () => {
    const overdue = projectActivityRetrySchedule({
      attempt: 2,
      maximumAttempts: 2,
      nextAttemptIso: new Date(BASE - 2_000).toISOString(),
      nowMs: BASE,
      policy: { initialIntervalMs: 5_000 },
      state: "Scheduled",
    });

    expect(
      overdue.upcoming.map((u) => [u.attempt, u.intervalMs, u.isFinal]),
    ).toEqual([[2, 0, true]]);
    expect(overdue.nextAttemptInMs).toBe(0);
    expect(overdue.remainingAttempts).toBe(1);
    expect(overdue.givesUpAtMs).toBeUndefined();

    const omittedNext = projectActivityRetrySchedule({
      attempt: 2,
      maximumAttempts: 2,
      nowMs: BASE,
      policy: { initialIntervalMs: 5_000 },
      state: "Scheduled",
    });

    expect(
      omittedNext.upcoming.map((u) => [u.attempt, u.intervalMs, u.isFinal]),
    ).toEqual([[2, 0, true]]);
    expect(omittedNext.nextAttemptInMs).toBe(0);
    expect(omittedNext.remainingAttempts).toBe(1);
    expect(omittedNext.givesUpAtMs).toBeUndefined();

    const fallbackScheduledTime = projectActivityRetrySchedule({
      attempt: 2,
      maximumAttempts: 4,
      nowMs: BASE,
      pendingScheduledTimeIso: new Date(BASE + 6_000).toISOString(),
      policy: { initialIntervalMs: 5_000, scheduleToCloseTimeoutMs: 120_000 },
      scheduledTimeIso: new Date(BASE - 20_000).toISOString(),
      state: "Scheduled",
    });

    expect(fallbackScheduledTime.upcoming[0]).toMatchObject({
      attempt: 2,
      intervalMs: 6_000,
    });
    expect(fallbackScheduledTime.nextAttemptInMs).toBe(6_000);
    expect(fallbackScheduledTime.budgets[0]?.leftMs).toBe(100_000);
  });

  it("caps retries at the Schedule-to-Close deadline when maximumAttempts is unlimited", () => {
    const result = projectActivityRetrySchedule({
      attempt: 1,
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 2,
        initialIntervalMs: 10_000,
        scheduleToCloseTimeoutMs: 45_000,
      },
      scheduledTimeIso: new Date(BASE - 5_000).toISOString(),
      state: "Started",
    });

    // Remaining deadline is 40s from now: attempt 2 (+10s), attempt 3 (+20s -> 30s), attempt 4 (+40s -> 70s > 40s).
    expect(result.upcoming.map((u) => u.attempt)).toEqual([2, 3]);
    expect(result.upcoming.every((u) => u.isEstimated)).toBe(true);
    expect(result.nextAttemptInMs).toBeUndefined();
    expect(result.givesUpReason).toBe("schedule-to-close");
    expect(result.givesUpAtMs).toBe(BASE + 40_000);
  });

  it("treats explicit live maximumAttempts: 0 as unlimited even when policy has a finite cap", () => {
    const result = projectActivityRetrySchedule({
      attempt: 3,
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        initialIntervalMs: 5_000,
        maximumAttempts: 3,
      },
      state: "Started",
    });

    expect(result.givesUpReason).toBe("unlimited");
    expect(result.remainingAttempts).toBeNull();
    expect(result.upcoming.length).toBeGreaterThan(0);
  });

  it("reports Start-to-Close and Heartbeat budgets while Started or CancelRequested, ignoring stale heartbeats", () => {
    const started = projectActivityRetrySchedule({
      attempt: 1,
      lastHeartbeatIso: new Date(BASE - 3_000).toISOString(),
      lastStartedIso: new Date(BASE - 4_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        heartbeatTimeoutMs: 10_000,
        startToCloseTimeoutMs: 30_000,
      },
      scheduledTimeIso: new Date(BASE - 5_000).toISOString(),
      state: "Started",
    });

    expect(started.budgets.map((b) => [b.label, b.leftMs])).toEqual([
      ["Start-to-Close", 26_000],
      ["Heartbeat", 7_000],
    ]);

    // Heartbeat from a prior attempt predating lastStartedIso is ignored.
    const staleHeartbeat = projectActivityRetrySchedule({
      attempt: 2,
      lastHeartbeatIso: new Date(BASE - 30_000).toISOString(),
      lastStartedIso: new Date(BASE - 1_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        heartbeatTimeoutMs: 10_000,
      },
      state: "Started",
    });

    expect(staleHeartbeat.budgets.map((b) => [b.label, b.leftMs])).toEqual([
      ["Heartbeat", 9_000],
    ]);

    // CancelRequested retains active attempt budgets and schedules no future retries.
    const canceling = projectActivityRetrySchedule({
      attempt: 2,
      lastHeartbeatIso: new Date(BASE - 3_000).toISOString(),
      lastStartedIso: new Date(BASE - 4_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        heartbeatTimeoutMs: 10_000,
        startToCloseTimeoutMs: 30_000,
      },
      state: "CancelRequested",
    });

    expect(canceling.budgets.map((b) => [b.label, b.leftMs])).toEqual([
      ["Start-to-Close", 26_000],
      ["Heartbeat", 7_000],
    ]);
    expect(canceling.upcoming).toEqual([]);
    expect(canceling.nextAttemptInMs).toBeUndefined();
    expect(canceling.remainingAttempts).toBe(0);
    expect(canceling.givesUpReason).toBe("cancel-requested");
  });

  it("uses explicit expirationTimeIso for the Schedule-to-Close budget", () => {
    const result = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 10_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        initialIntervalMs: 5_000,
        scheduleToCloseTimeoutMs: 60_000,
      },
      scheduledTimeIso: new Date(BASE - 10_000).toISOString(),
      state: "Started",
    });

    expect(result.deadlineMs).toBe(BASE + 10_000);
    expect(result.budgets[0]).toMatchObject({
      label: "Schedule-to-Close",
      leftMs: 10_000,
      totalMs: 20_000,
    });
  });

  it("preserves finite attempt limits and policy classification past the maxWalk preview bound", () => {
    const noDeadline = projectActivityRetrySchedule({
      attempt: 1,
      maximumAttempts: 1_000,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000,
      },
      state: "Started",
    });

    expect(noDeadline.givesUpReason).toBe("max-attempts");
    expect(noDeadline.remainingAttempts).toBe(999);
    expect(noDeadline.givesUpAtMs).toBeUndefined();

    const attemptCapWinsPastWalk = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 502,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000,
      },
      state: "Started",
    });

    expect(attemptCapWinsPastWalk.givesUpReason).toBe("max-attempts");
    expect(attemptCapWinsPastWalk.remainingAttempts).toBe(501);
    expect(attemptCapWinsPastWalk.givesUpAtMs).toBeUndefined();

    const deadlineWinsPastWalk = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 1_000,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000,
      },
      state: "Started",
    });

    expect(deadlineWinsPastWalk.givesUpReason).toBe("schedule-to-close");
    expect(deadlineWinsPastWalk.givesUpAtMs).toBe(BASE + 600_000);
    expect(deadlineWinsPastWalk.remainingAttempts).toBe(600);

    // Unlimited attempts with constant 1s backoff stay exact across the 500-step walk boundary.
    const unlimitedAt500 = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 500_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000,
      },
      state: "Started",
    });
    expect(unlimitedAt500.givesUpReason).toBe("schedule-to-close");
    expect(unlimitedAt500.remainingAttempts).toBe(500);

    const unlimitedAt501 = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 501_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000,
      },
      state: "Started",
    });
    expect(unlimitedAt501.givesUpReason).toBe("schedule-to-close");
    expect(unlimitedAt501.givesUpAtMs).toBe(BASE + 501_000);
    expect(unlimitedAt501.remainingAttempts).toBe(501);

    // Unlimited attempts whose backoff has not yet reached maximumIntervalMs stay null.
    const unlimitedUnsaturated = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 10_000_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1.001,
        initialIntervalMs: 1_000,
        maximumIntervalMs: 1_000_000_000,
      },
      state: "Started",
    });
    expect(unlimitedUnsaturated.givesUpReason).toBe("schedule-to-close");
    expect(unlimitedUnsaturated.remainingAttempts).toBeNull();

    // Constant backoff with a fractional initialIntervalMs uses the walked interval past maxWalk.
    const fractionalUnlimited = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 0,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000.25,
      },
      state: "Started",
    });
    expect(fractionalUnlimited.givesUpReason).toBe("schedule-to-close");
    expect(fractionalUnlimited.givesUpAtMs).toBe(BASE + 600_000);
    expect(fractionalUnlimited.remainingAttempts).toBe(600);

    const fractionalExactCap = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 601,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000.25,
      },
      state: "Started",
    });
    expect(fractionalExactCap.givesUpReason).toBe("max-attempts");
    expect(fractionalExactCap.remainingAttempts).toBe(600);

    const fractionalDeadlineCap = projectActivityRetrySchedule({
      attempt: 1,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 700,
      nowMs: BASE,
      policy: {
        backoffCoefficient: 1,
        initialIntervalMs: 1_000.25,
      },
      state: "Started",
    });
    expect(fractionalDeadlineCap.givesUpReason).toBe("schedule-to-close");
    expect(fractionalDeadlineCap.givesUpAtMs).toBe(BASE + 600_000);
    expect(fractionalDeadlineCap.remainingAttempts).toBe(600);
  });

  it("keeps remainingAttempts consistent and avoids attaching deadline to max-attempts when paused", () => {
    const paused = projectActivityRetrySchedule({
      attempt: 2,
      expirationTimeIso: new Date(BASE + 600_000).toISOString(),
      maximumAttempts: 5,
      nowMs: BASE,
      paused: true,
      state: "Scheduled",
    });

    expect(paused.givesUpReason).toBe("max-attempts");
    expect(paused.givesUpAtMs).toBeUndefined();
    expect(paused.deadlineMs).toBe(BASE + 600_000);
    expect(paused.remainingAttempts).toBe(4);
    expect(paused.upcoming).toEqual([]);
  });

  it("keeps nextAttemptInMs available even when maxUpcoming is 0", () => {
    const result = projectActivityRetrySchedule({
      attempt: 2,
      maximumAttempts: 5,
      maxUpcoming: 0,
      nextAttemptIso: new Date(BASE + 6_000).toISOString(),
      nowMs: BASE,
      state: "Scheduled",
    });

    expect(result.upcoming).toEqual([]);
    expect(result.nextAttemptInMs).toBe(6_000);
  });
});
