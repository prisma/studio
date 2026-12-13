import { describe, expect, it } from "vitest";

import { alignRunSpans, diffRunInputs } from "./run-compare";
import type { TemporalGroupedSpan } from "./types";

function span(
  overrides: Partial<TemporalGroupedSpan> & {
    id: string;
    label: string;
    startedEventId: number;
  },
): TemporalGroupedSpan {
  return {
    durationMs: 120,
    eventIds: [overrides.startedEventId],
    kind: "activity",
    startOffsetMs: 0,
    status: "completed",
    timestamp: "2026-11-23T10:00:00.000Z",
    ...overrides,
  };
}

describe("diffRunInputs", () => {
  it("identifies changed, missing, extra, and matching keys", () => {
    const rows = diffRunInputs(
      { amount: 9900, currency: "USD", promo: "BAD" },
      { amount: 4200, currency: "USD", region: "eu" },
    );

    expect(rows).toEqual([
      { baseline: 4200, current: 9900, key: "amount", kind: "changed" },
      { baseline: "USD", current: "USD", key: "currency", kind: "same" },
      { current: "BAD", key: "promo", kind: "only-current" },
      { baseline: "eu", key: "region", kind: "only-baseline" },
    ]);
  });

  it("preserves nested array depth instead of recursively unwrapping arrays", () => {
    const rows = diffRunInputs([[{ x: 1 }]], [[[{ x: 1 }]]]);

    expect(rows).toEqual([
      {
        baseline: [[[{ x: 1 }]]],
        current: [[{ x: 1 }]],
        key: "input",
        kind: "changed",
      },
    ]);

    expect(diffRunInputs([[{ a: 1 }]], [{ a: 1 }])).toEqual([
      {
        baseline: [{ a: 1 }],
        current: [[{ a: 1 }]],
        key: "input",
        kind: "changed",
      },
    ]);
  });

  it("sorts nested object keys by exact code-unit order so canonically equivalent keys stay deterministic", () => {
    const current = { meta: { "\u00e9": 1, "e\u0301": 2 } };
    const baseline = { meta: { "e\u0301": 2, "\u00e9": 1 } };

    expect(diffRunInputs(current, baseline)).toEqual([
      {
        baseline: baseline.meta,
        current: current.meta,
        key: "meta",
        kind: "same",
      },
    ]);
  });

  it("reports opaque encoded payloads as not-comparable, including inside argument arrays", () => {
    const opaque = {
      $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 },
    };

    expect(diffRunInputs(opaque, opaque)).toEqual([
      {
        baseline: opaque,
        current: opaque,
        key: "input",
        kind: "not-comparable",
      },
    ]);
    expect(diffRunInputs([opaque], [opaque])).toEqual([
      {
        baseline: [opaque],
        current: [opaque],
        key: "input",
        kind: "not-comparable",
      },
    ]);
    expect(diffRunInputs([{ id: 1 }, opaque], [{ id: 1 }, opaque])).toEqual([
      {
        baseline: [{ id: 1 }, opaque],
        current: [{ id: 1 }, opaque],
        key: "input",
        kind: "not-comparable",
      },
    ]);
    expect(
      diffRunInputs({ id: 1, secret: opaque }, { id: 1, secret: opaque }),
    ).toEqual([
      { baseline: 1, current: 1, key: "id", kind: "same" },
      {
        baseline: opaque,
        current: opaque,
        key: "secret",
        kind: "not-comparable",
      },
    ]);
  });
});

describe("alignRunSpans", () => {
  it("highlights where a failed run diverged from a completed baseline", () => {
    const rows = alignRunSpans(
      [
        span({ id: "a1", label: "validateCart", startedEventId: 5 }),
        span({
          id: "a2",
          label: "chargeCard",
          startedEventId: 11,
          status: "failed",
        }),
      ],
      [
        span({ id: "b1", label: "validateCart", startedEventId: 5 }),
        span({ id: "b2", label: "chargeCard", startedEventId: 11 }),
        span({ id: "b3", label: "issueReceipt", startedEventId: 17 }),
      ],
    );

    expect(rows.map((r) => r.kind)).toEqual([
      "match",
      "status-diff",
      "only-baseline",
    ]);
  });

  it("keeps later common steps aligned after an inserted step", () => {
    const rows = alignRunSpans(
      [
        span({ id: "a1", label: "Validate", startedEventId: 5 }),
        span({ id: "a2", label: "FraudCheck", startedEventId: 9 }),
        span({
          id: "a3",
          label: "Charge",
          startedEventId: 13,
          status: "failed",
        }),
        span({ id: "a4", label: "Receipt", startedEventId: 17 }),
      ],
      [
        span({ id: "b1", label: "Validate", startedEventId: 5 }),
        span({ id: "b2", label: "Charge", startedEventId: 11 }),
        span({ id: "b3", label: "Receipt", startedEventId: 17 }),
      ],
    );

    expect(
      rows.map((r) => [
        r.kind,
        r.current?.label ?? null,
        r.baseline?.label ?? null,
      ]),
    ).toEqual([
      ["match", "Validate", "Validate"],
      ["only-current", "FraudCheck", null],
      ["status-diff", "Charge", "Charge"],
      ["match", "Receipt", "Receipt"],
    ]);
  });

  it("compares Timers by summary or exact timerMs rather than sequence labels", () => {
    const differentWait = alignRunSpans(
      [
        span({
          id: "t1",
          kind: "timer",
          label: "Timer: 1",
          startedEventId: 5,
          status: "fired",
          timerMs: 30_000,
        }),
      ],
      [
        span({
          id: "t2",
          kind: "timer",
          label: "Timer: 1",
          startedEventId: 5,
          status: "fired",
          timerMs: 300_000,
        }),
      ],
    );

    expect(differentWait.map((r) => r.kind)).toEqual(["diverged"]);

    const sameWaitDifferentLabel = alignRunSpans(
      [
        span({
          id: "t1",
          kind: "timer",
          label: "Timer: 1",
          startedEventId: 5,
          status: "fired",
          timerMs: 30_000,
        }),
        span({
          id: "t2",
          kind: "timer",
          label: "Timer: 2",
          startedEventId: 9,
          status: "fired",
          timerMs: 60_000,
          userSummary: "Wait for review",
        }),
      ],
      [
        span({
          id: "b1",
          kind: "timer",
          label: "Timer: 4",
          startedEventId: 5,
          status: "fired",
          timerMs: 30_000,
        }),
        span({
          id: "b2",
          kind: "timer",
          label: "Timer: 5",
          startedEventId: 9,
          status: "fired",
          timerMs: 120_000,
          userSummary: "Wait for review",
        }),
      ],
    );

    expect(sameWaitDifferentLabel.map((r) => r.kind)).toEqual([
      "match",
      "match",
    ]);
  });

  it("aligns shifted steps via LCS without painting subsequent steps red", () => {
    const rows = alignRunSpans(
      [
        span({ id: "a1", label: "validateCart", startedEventId: 5 }),
        span({
          id: "a-extra",
          kind: "timer",
          label: "Timer 10s",
          startedEventId: 8,
          status: "fired",
        }),
        span({
          durationMs: 600,
          id: "a2",
          input: { customer: { tier: "enterprise" } },
          label: "chargeCard",
          startedEventId: 11,
        }),
        span({ id: "a3", label: "issueReceipt", startedEventId: 17 }),
      ],
      [
        span({ id: "b1", label: "validateCart", startedEventId: 5 }),
        span({
          durationMs: 100,
          id: "b2",
          input: { customer: { tier: "free" } },
          label: "chargeCard",
          startedEventId: 11,
        }),
        span({ id: "b3", label: "sendFallbackEmail", startedEventId: 17 }),
      ],
    );

    expect(rows.map((r) => r.kind)).toEqual([
      "match",
      "only-current",
      "match",
      "diverged",
    ]);
    expect(rows[2]!.current?.label).toBe("chargeCard");
    expect(rows[2]!.baseline?.label).toBe("chargeCard");
    expect(rows[2]!.durationDeltaMs).toBe(500);
    expect(rows[2]!.durationRatio).toBe(6);
    expect(rows[2]!.inputDiffs).toEqual([
      {
        baseline: "free",
        current: "enterprise",
        key: "customer.tier",
        kind: "changed",
      },
    ]);
  });

  it("detects array-to-scalar output changes without unwrapping singleton arrays", () => {
    const rows = alignRunSpans(
      [span({ id: "a1", label: "compute", output: [7], startedEventId: 5 })],
      [span({ id: "b1", label: "compute", output: 7, startedEventId: 5 })],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]!.outputDiffs).toEqual([
      { baseline: 7, current: [7], key: "output", kind: "changed" },
    ]);
  });

  it("detects nested root-cause error changes even when outer errors match", () => {
    const rows = alignRunSpans(
      [
        span({
          error: {
            cause: { message: "card declined", type: "CardError" },
            message: "Activity task failed",
            type: "ActivityFailure",
          },
          id: "a1",
          label: "chargeCard",
          startedEventId: 5,
          status: "failed",
        }),
        span({
          error: {
            cause: { message: "same cause", type: "SameError" },
            message: "Activity task failed",
            type: "ActivityFailure",
          },
          id: "a2",
          label: "notify",
          startedEventId: 9,
          status: "failed",
        }),
        span({
          error: { message: "Outer A", type: "ErrA" },
          id: "a3",
          label: "audit",
          startedEventId: 13,
          status: "failed",
        }),
      ],
      [
        span({
          error: {
            cause: { message: "gateway unavailable", type: "GatewayError" },
            message: "Activity task failed",
            type: "ActivityFailure",
          },
          id: "b1",
          label: "chargeCard",
          startedEventId: 5,
          status: "failed",
        }),
        span({
          error: {
            cause: { message: "same cause", type: "SameError" },
            message: "Activity task failed",
            type: "ActivityFailure",
          },
          id: "b2",
          label: "notify",
          startedEventId: 9,
          status: "failed",
        }),
        span({
          error: { message: "Outer B", type: "ErrB" },
          id: "b3",
          label: "audit",
          startedEventId: 13,
          status: "failed",
        }),
      ],
    );

    expect(rows[0]!.errorChanged).toBe(true);
    expect(rows[0]!.errorDiff).toEqual({
      baselineMessage: "gateway unavailable",
      currentMessage: "card declined",
    });

    expect(rows[1]!.errorChanged).toBeUndefined();
    expect(rows[1]!.errorDiff).toBeUndefined();

    expect(rows[2]!.errorChanged).toBe(true);
    expect(rows[2]!.errorDiff).toEqual({
      baselineMessage: "Outer B",
      currentMessage: "Outer A",
    });
  });

  it("resynchronizes above the LCS limit after an inserted timer and preserves long identical runs", () => {
    const shared300 = Array.from({ length: 300 }, (_, i) =>
      span({ id: `s-${i}`, label: `activity_${i}`, startedEventId: i + 10 }),
    );

    // 300 identical steps with no insertion stay matched.
    const identical = alignRunSpans(shared300, shared300);
    expect(identical).toHaveLength(300);
    expect(identical.every((r) => r.kind === "match")).toBe(true);

    // 302 vs 301 steps (inserted timer before 300 unchanged activities + different terminal step
    // so suffix trimming cannot bypass the > MAX_LCS_SPANS branch).
    const current = [
      span({
        id: "t-insert",
        kind: "timer",
        label: "Timer 5s",
        startedEventId: 2,
        status: "fired",
        timerMs: 5_000,
      }),
      ...shared300,
      span({ id: "end-cur", label: "finishCurrent", startedEventId: 900 }),
    ];
    const baseline = [
      ...shared300,
      span({ id: "end-base", label: "finishBaseline", startedEventId: 900 }),
    ];

    const resynced = alignRunSpans(current, baseline);
    expect(resynced[0]!.kind).toBe("only-current");
    expect(resynced[0]!.current?.id).toBe("t-insert");
    const matchedActivities = resynced.filter((r) => r.kind === "match");
    expect(matchedActivities).toHaveLength(300);
    // Different terminal steps have no correspondence and are emitted unaligned without pairwise diffs.
    const tail = resynced.slice(-2);
    expect(tail.map((r) => r.kind)).toEqual(["only-current", "only-baseline"]);
    expect(tail.every((r) => r.durationDeltaMs === undefined)).toBe(true);
  });
});

describe("diffRunInputs nested paths", () => {
  it("expands changed nested objects into dot/bracket paths", () => {
    const rows = diffRunInputs(
      {
        customer: { address: { country: "DE" }, id: "c1" },
        items: [{ amount: 200 }],
        stable: { a: 1 },
      },
      {
        customer: { address: { country: "US" }, id: "c1" },
        items: [{ amount: 100 }],
        stable: { a: 1 },
      },
    );

    expect(rows).toEqual([
      {
        baseline: "US",
        current: "DE",
        key: "customer.address.country",
        kind: "changed",
      },
      {
        baseline: 100,
        current: 200,
        key: "items[0].amount",
        kind: "changed",
      },
      {
        baseline: { a: 1 },
        current: { a: 1 },
        key: "stable",
        kind: "same",
      },
    ]);
  });
});
