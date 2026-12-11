import { summaryOf } from "./type-map";
import type { TemporalGroupedSpan } from "./types";

export interface RunInputDiffRow {
  baseline?: unknown;
  current?: unknown;
  key: string;
  kind:
    | "changed"
    | "not-comparable"
    | "only-baseline"
    | "only-current"
    | "same";
}

export interface AlignedSpanRow {
  baseline?: TemporalGroupedSpan;
  current?: TemporalGroupedSpan;
  index: number;
  kind: "diverged" | "match" | "only-baseline" | "only-current" | "status-diff";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEncodedPayload(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.prototype.hasOwnProperty.call(value, "$encodedPayload") &&
    isPlainObject(value.$encodedPayload)
  );
}

function containsEncodedPayload(value: unknown): boolean {
  if (isEncodedPayload(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(containsEncodedPayload);
  }
  if (isPlainObject(value)) {
    return Object.values(value).some(containsEncodedPayload);
  }
  return false;
}

/**
 * Unwraps at most the single-argument envelope `[arg]` so nested arrays such as
 * `[[{x:1}]]` vs `[[[{x:1}]]]` keep their array structure for comparison.
 */
function asPlainObject(value: unknown): Record<string, unknown> | null {
  const unwrapped: unknown =
    Array.isArray(value) && value.length === 1 ? value[0] : value;

  if (isPlainObject(unwrapped) && !isEncodedPayload(unwrapped)) {
    return unwrapped;
  }

  return null;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/** Compares the inputs of two runs key-by-key when both are objects, or as one value. */
export function diffRunInputs(
  currentInput: unknown,
  baselineInput: unknown,
): RunInputDiffRow[] {
  const currentObj = asPlainObject(currentInput);
  const baselineObj = asPlainObject(baselineInput);

  if (!currentObj || !baselineObj) {
    if (
      containsEncodedPayload(currentInput) ||
      containsEncodedPayload(baselineInput)
    ) {
      return [
        {
          baseline: baselineInput,
          current: currentInput,
          key: "input",
          kind: "not-comparable",
        },
      ];
    }

    const same = stableJson(currentInput) === stableJson(baselineInput);
    return [
      {
        baseline: baselineInput,
        current: currentInput,
        key: "input",
        kind: same ? "same" : "changed",
      },
    ];
  }

  const keys = Array.from(
    new Set([...Object.keys(currentObj), ...Object.keys(baselineObj)]),
  ).sort();

  return keys.map((key) => {
    const hasCurrent = Object.prototype.hasOwnProperty.call(currentObj, key);
    const hasBaseline = Object.prototype.hasOwnProperty.call(baselineObj, key);

    if (hasCurrent && !hasBaseline) {
      return { current: currentObj[key], key, kind: "only-current" };
    }
    if (!hasCurrent && hasBaseline) {
      return { baseline: baselineObj[key], key, kind: "only-baseline" };
    }
    if (
      containsEncodedPayload(currentObj[key]) ||
      containsEncodedPayload(baselineObj[key])
    ) {
      return {
        baseline: baselineObj[key],
        current: currentObj[key],
        key,
        kind: "not-comparable",
      };
    }
    const same = stableJson(currentObj[key]) === stableJson(baselineObj[key]);
    return {
      baseline: baselineObj[key],
      current: currentObj[key],
      key,
      kind: same ? "same" : "changed",
    };
  });
}

function isStepSpan(span: TemporalGroupedSpan): boolean {
  return span.kind !== "workflow" && span.kind !== "workflow-task";
}

function stepKey(span: TemporalGroupedSpan): string {
  if (span.kind === "timer") {
    const summary = summaryOf(span);

    if (summary !== undefined) {
      return JSON.stringify(["timer", "summary", summary]);
    }

    if (span.timerMs !== undefined) {
      return JSON.stringify(["timer", "duration", span.timerMs]);
    }

    return JSON.stringify(["timer", "unnamed"]);
  }

  return JSON.stringify([span.kind, span.label]);
}

/**
 * Lines up the ordered steps of a failed run against a completed baseline run
 * using an order-preserving alignment so inserted/skipped steps do not shift
 * later common steps out of alignment.
 */
export function alignRunSpans(
  currentSpans: readonly TemporalGroupedSpan[],
  baselineSpans: readonly TemporalGroupedSpan[],
): AlignedSpanRow[] {
  const current = currentSpans
    .filter(isStepSpan)
    .sort((a, b) => a.startedEventId - b.startedEventId);
  const baseline = baselineSpans
    .filter(isStepSpan)
    .sort((a, b) => a.startedEventId - b.startedEventId);
  const currentKeys = current.map(stepKey);
  const baselineKeys = baseline.map(stepKey);
  const rows: AlignedSpanRow[] = [];

  // Trim matching prefix and suffix so LCS only runs on the differing middle.
  let prefix = 0;

  while (
    prefix < current.length &&
    prefix < baseline.length &&
    currentKeys[prefix] === baselineKeys[prefix]
  ) {
    const c = current[prefix]!;
    const b = baseline[prefix]!;

    rows.push({
      baseline: b,
      current: c,
      index: rows.length,
      kind: c.status === b.status ? "match" : "status-diff",
    });
    prefix++;
  }

  let currentEnd = current.length;
  let baselineEnd = baseline.length;

  while (
    currentEnd > prefix &&
    baselineEnd > prefix &&
    currentKeys[currentEnd - 1] === baselineKeys[baselineEnd - 1]
  ) {
    currentEnd--;
    baselineEnd--;
  }

  const m = currentEnd - prefix;
  const n = baselineEnd - prefix;
  const unmatchedCurrent: TemporalGroupedSpan[] = [];
  const unmatchedBaseline: TemporalGroupedSpan[] = [];
  const flushUnmatched = () => {
    const pairCount = Math.max(
      unmatchedCurrent.length,
      unmatchedBaseline.length,
    );

    for (let k = 0; k < pairCount; k++) {
      const c = unmatchedCurrent[k];
      const b = unmatchedBaseline[k];

      if (c && b) {
        rows.push({
          baseline: b,
          current: c,
          index: rows.length,
          kind: "diverged",
        });
      } else if (c) {
        rows.push({ current: c, index: rows.length, kind: "only-current" });
      } else if (b) {
        rows.push({ baseline: b, index: rows.length, kind: "only-baseline" });
      }
    }

    unmatchedCurrent.length = 0;
    unmatchedBaseline.length = 0;
  };

  if (m > 0 && n > 0) {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i--) {
      const cKey = currentKeys[prefix + i]!;

      for (let j = n - 1; j >= 0; j--) {
        if (cKey === baselineKeys[prefix + j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
        } else {
          dp[i * cols + j] = Math.max(
            dp[(i + 1) * cols + j]!,
            dp[i * cols + (j + 1)]!,
          );
        }
      }
    }

    let i = 0;
    let j = 0;

    while (i < m && j < n) {
      if (currentKeys[prefix + i] === baselineKeys[prefix + j]) {
        flushUnmatched();
        const c = current[prefix + i]!;
        const b = baseline[prefix + j]!;

        rows.push({
          baseline: b,
          current: c,
          index: rows.length,
          kind: c.status === b.status ? "match" : "status-diff",
        });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        unmatchedCurrent.push(current[prefix + i]!);
        i++;
      } else {
        unmatchedBaseline.push(baseline[prefix + j]!);
        j++;
      }
    }

    while (i < m) {
      unmatchedCurrent.push(current[prefix + i]!);
      i++;
    }

    while (j < n) {
      unmatchedBaseline.push(baseline[prefix + j]!);
      j++;
    }

    flushUnmatched();
  } else {
    for (let i = prefix; i < currentEnd; i++) {
      unmatchedCurrent.push(current[i]!);
    }
    for (let j = prefix; j < baselineEnd; j++) {
      unmatchedBaseline.push(baseline[j]!);
    }
    flushUnmatched();
  }

  for (let offset = 0; offset < current.length - currentEnd; offset++) {
    const c = current[currentEnd + offset]!;
    const b = baseline[baselineEnd + offset]!;

    rows.push({
      baseline: b,
      current: c,
      index: rows.length,
      kind: c.status === b.status ? "match" : "status-diff",
    });
  }

  return rows;
}
