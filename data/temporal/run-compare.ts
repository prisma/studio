import { summaryOf } from "./type-map";
import type { TemporalFailureInfo, TemporalGroupedSpan } from "./types";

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
  durationDeltaMs?: number;
  durationRatio?: number;
  errorChanged?: boolean;
  errorDiff?: { baselineMessage?: string; currentMessage?: string };
  index: number;
  inputDiffs?: RunInputDiffRow[];
  kind: "diverged" | "match" | "only-baseline" | "only-current" | "status-diff";
  outputDiffs?: RunInputDiffRow[];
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

export function stableJson(value: unknown): string {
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

/**
 * Recursively compares two arbitrary JSON values up to `maxDepth`, emitting
 * dot/bracket paths (e.g. `customer.address.country`, `items[0].amount`).
 * When both values are equal at a node, emits a single `"same"` row at top level
 * (or omits nested `"same"` rows unless `includeSame` is true) so diffs stay concise.
 * Opaque `$encodedPayload` markers are reported as `"not-comparable"` rather
 * than expanded or compared by metadata equality.
 */
export function diffJsonPayloads(
  currentValue: unknown,
  baselineValue: unknown,
  options: {
    includeSame?: boolean;
    maxDepth?: number;
    rootKey?: string;
    unwrapSingletonArray?: boolean;
  } = {},
): RunInputDiffRow[] {
  const {
    includeSame = false,
    maxDepth = 6,
    rootKey = "value",
    unwrapSingletonArray = false,
  } = options;

  const currentNorm: unknown =
    unwrapSingletonArray &&
    Array.isArray(currentValue) &&
    currentValue.length === 1
      ? (currentValue as unknown[])[0]
      : currentValue;
  const baselineNorm: unknown =
    unwrapSingletonArray &&
    Array.isArray(baselineValue) &&
    baselineValue.length === 1
      ? (baselineValue as unknown[])[0]
      : baselineValue;

  if (currentNorm === undefined && baselineNorm === undefined) {
    return [];
  }

  const rows: RunInputDiffRow[] = [];

  const walk = (
    cur: unknown,
    base: unknown,
    path: string,
    depth: number,
  ): void => {
    if (cur === undefined && base === undefined) {
      return;
    }
    if (cur !== undefined && base === undefined) {
      rows.push({ current: cur, key: path || rootKey, kind: "only-current" });
      return;
    }
    if (cur === undefined && base !== undefined) {
      rows.push({
        baseline: base,
        key: path || rootKey,
        kind: "only-baseline",
      });
      return;
    }
    if (isEncodedPayload(cur) || isEncodedPayload(base)) {
      rows.push({
        baseline: base,
        current: cur,
        key: path || rootKey,
        kind: "not-comparable",
      });
      return;
    }
    const hasEncoded =
      containsEncodedPayload(cur) || containsEncodedPayload(base);
    if (!hasEncoded && stableJson(cur) === stableJson(base)) {
      if (includeSame && depth === 0 && path) {
        rows.push({ baseline: base, current: cur, key: path, kind: "same" });
      }
      return;
    }
    if (depth >= maxDepth) {
      rows.push({
        baseline: base,
        current: cur,
        key: path || rootKey,
        kind: hasEncoded ? "not-comparable" : "changed",
      });
      return;
    }
    if (isPlainObject(cur) && isPlainObject(base)) {
      const keys = Array.from(
        new Set([...Object.keys(cur), ...Object.keys(base)]),
      ).sort();
      for (const k of keys) {
        const nextPath = path ? `${path}.${k}` : k;
        const hasC = Object.prototype.hasOwnProperty.call(cur, k);
        const hasB = Object.prototype.hasOwnProperty.call(base, k);
        if (hasC && !hasB) {
          rows.push({ current: cur[k], key: nextPath, kind: "only-current" });
        } else if (!hasC && hasB) {
          rows.push({
            baseline: base[k],
            key: nextPath,
            kind: "only-baseline",
          });
        } else {
          walk(cur[k], base[k], nextPath, depth + 1);
        }
      }
      return;
    }
    if (Array.isArray(cur) && Array.isArray(base)) {
      const maxLen = Math.max(cur.length, base.length);
      if (maxLen > 32) {
        rows.push({
          baseline: base,
          current: cur,
          key: path || rootKey,
          kind: hasEncoded ? "not-comparable" : "changed",
        });
        return;
      }
      for (let i = 0; i < maxLen; i++) {
        const nextPath = `${path || rootKey}[${i}]`;
        if (i >= base.length) {
          rows.push({ current: cur[i], key: nextPath, kind: "only-current" });
        } else if (i >= cur.length) {
          rows.push({
            baseline: base[i],
            key: nextPath,
            kind: "only-baseline",
          });
        } else {
          walk(cur[i], base[i], nextPath, depth + 1);
        }
      }
      return;
    }
    rows.push({
      baseline: base,
      current: cur,
      key: path || rootKey,
      kind: hasEncoded ? "not-comparable" : "changed",
    });
  };

  if (
    isPlainObject(currentNorm) &&
    isPlainObject(baselineNorm) &&
    !isEncodedPayload(currentNorm) &&
    !isEncodedPayload(baselineNorm)
  ) {
    const keys = Array.from(
      new Set([...Object.keys(currentNorm), ...Object.keys(baselineNorm)]),
    ).sort();
    for (const k of keys) {
      const hasC = Object.prototype.hasOwnProperty.call(currentNorm, k);
      const hasB = Object.prototype.hasOwnProperty.call(baselineNorm, k);
      if (hasC && !hasB) {
        rows.push({ current: currentNorm[k], key: k, kind: "only-current" });
      } else if (!hasC && hasB) {
        rows.push({ baseline: baselineNorm[k], key: k, kind: "only-baseline" });
      } else if (
        isEncodedPayload(currentNorm[k]) ||
        isEncodedPayload(baselineNorm[k])
      ) {
        rows.push({
          baseline: baselineNorm[k],
          current: currentNorm[k],
          key: k,
          kind: "not-comparable",
        });
      } else if (
        !containsEncodedPayload(currentNorm[k]) &&
        !containsEncodedPayload(baselineNorm[k]) &&
        stableJson(currentNorm[k]) === stableJson(baselineNorm[k])
      ) {
        if (includeSame) {
          rows.push({
            baseline: baselineNorm[k],
            current: currentNorm[k],
            key: k,
            kind: "same",
          });
        }
      } else {
        walk(currentNorm[k], baselineNorm[k], k, 1);
      }
    }
    return rows;
  }

  walk(currentNorm, baselineNorm, "", 0);
  if (rows.length === 0 && includeSame) {
    rows.push({
      baseline: baselineValue,
      current: currentValue,
      key: rootKey,
      kind: "same",
    });
  }
  return rows;
}

/**
 * Compares the inputs of two runs recursively when both are objects, preserving
 * top-level unchanged keys as `"same"` rows and expanding changed nested objects
 * into dot/bracket paths so engineers immediately spot deep payload changes.
 */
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

  return diffJsonPayloads(currentObj, baselineObj, {
    includeSame: true,
    maxDepth: 6,
    rootKey: "input",
  });
}

function isStepSpan(span: TemporalGroupedSpan): boolean {
  return span.kind !== "workflow" && span.kind !== "workflow-task";
}

function stepKey(span: TemporalGroupedSpan): string {
  const summary = summaryOf(span);

  if (span.kind === "timer") {
    if (summary !== undefined) {
      return JSON.stringify(["timer", "summary", summary]);
    }

    if (span.timerMs !== undefined) {
      return JSON.stringify(["timer", "duration", span.timerMs]);
    }

    return JSON.stringify(["timer", "unnamed"]);
  }

  return JSON.stringify([span.kind, summary ?? span.label]);
}

function compareFailureChains(
  current: TemporalFailureInfo | undefined,
  baseline: TemporalFailureInfo | undefined,
): {
  changed: boolean;
  diff?: { baselineMessage?: string; currentMessage?: string };
} {
  let cur = current;
  let base = baseline;
  const seenCur = new Set<TemporalFailureInfo>();
  const seenBase = new Set<TemporalFailureInfo>();

  while (cur || base) {
    const curMsg = cur?.message;
    const baseMsg = base?.message;
    const curType = cur?.type;
    const baseType = base?.type;

    if (
      stableJson(curMsg ?? null) !== stableJson(baseMsg ?? null) ||
      stableJson(curType ?? null) !== stableJson(baseType ?? null)
    ) {
      return {
        changed: true,
        diff: {
          ...(baseMsg !== undefined ? { baselineMessage: baseMsg } : {}),
          ...(curMsg !== undefined ? { currentMessage: curMsg } : {}),
        },
      };
    }

    if (cur) {
      if (seenCur.has(cur)) break;
      seenCur.add(cur);
      cur = cur.cause;
    }
    if (base) {
      if (seenBase.has(base)) break;
      seenBase.add(base);
      base = base.cause;
    }
  }

  return { changed: false };
}

function enrichAlignedPair(
  current: TemporalGroupedSpan,
  baseline: TemporalGroupedSpan,
  index: number,
  kind: AlignedSpanRow["kind"],
): AlignedSpanRow {
  const durationDeltaMs = current.durationMs - baseline.durationMs;
  const durationRatio =
    baseline.durationMs > 0
      ? Number((current.durationMs / baseline.durationMs).toFixed(2))
      : undefined;
  const inputDiffs =
    current.input !== undefined || baseline.input !== undefined
      ? diffJsonPayloads(current.input, baseline.input, {
          includeSame: false,
          maxDepth: 5,
          rootKey: "input",
        })
      : [];
  const outputDiffs =
    current.output !== undefined || baseline.output !== undefined
      ? diffJsonPayloads(current.output, baseline.output, {
          includeSame: false,
          maxDepth: 5,
          rootKey: "output",
        })
      : [];
  const errorComparison = compareFailureChains(current.error, baseline.error);

  return {
    baseline,
    current,
    durationDeltaMs,
    ...(durationRatio !== undefined ? { durationRatio } : {}),
    ...(errorComparison.changed ? { errorChanged: true } : {}),
    ...(errorComparison.diff ? { errorDiff: errorComparison.diff } : {}),
    index,
    ...(inputDiffs.length > 0 ? { inputDiffs } : {}),
    kind,
    ...(outputDiffs.length > 0 ? { outputDiffs } : {}),
  };
}

const MAX_LCS_SPANS = 300;
const BOUNDED_ALIGNMENT_WINDOW = 64;

function firstIndexAtOrAfter(
  sortedIndices: readonly number[],
  minIndex: number,
): number | undefined {
  let lo = 0;
  let hi = sortedIndices.length - 1;
  let ans: number | undefined;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const val = sortedIndices[mid]!;
    if (val >= minIndex) {
      ans = val;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  return ans;
}

/**
 * Aligns the ordered steps of two runs using Longest Common Subsequence (LCS)
 * keyed by normalized step identity (`stepKey`: timer summary/duration or
 * `kind` + `userSummary ?? label`), so an inserted Timer, Signal, or retry does
 * not shift every subsequent step into a false "diverged" state. Trims common
 * prefix/suffix first and falls back to bounded resynchronizing alignment when
 * the differing middle exceeds 300 steps.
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

  if (current.length === 0 && baseline.length === 0) {
    return [];
  }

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

    rows.push(
      enrichAlignedPair(
        c,
        b,
        rows.length,
        c.status === b.status ? "match" : "status-diff",
      ),
    );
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
        rows.push(enrichAlignedPair(c, b, rows.length, "diverged"));
      } else if (c) {
        rows.push({ current: c, index: rows.length, kind: "only-current" });
      } else if (b) {
        rows.push({ baseline: b, index: rows.length, kind: "only-baseline" });
      }
    }

    unmatchedCurrent.length = 0;
    unmatchedBaseline.length = 0;
  };

  if (m > MAX_LCS_SPANS || n > MAX_LCS_SPANS) {
    // Above MAX_LCS_SPANS in the differing middle, use bounded lookahead
    // alignment to resynchronize after insertions/deletions. Unmatched steps
    // are emitted as unaligned rather than paired with unrelated steps.
    const baselinePositions = new Map<string, number[]>();
    for (let idx = 0; idx < n; idx++) {
      const key = baselineKeys[prefix + idx]!;
      let list = baselinePositions.get(key);
      if (!list) {
        list = [];
        baselinePositions.set(key, list);
      }
      list.push(idx);
    }

    let i = 0;
    let j = 0;

    while (i < m && j < n) {
      if (currentKeys[prefix + i] === baselineKeys[prefix + j]) {
        const c = current[prefix + i]!;
        const b = baseline[prefix + j]!;
        rows.push(
          enrichAlignedPair(
            c,
            b,
            rows.length,
            c.status === b.status ? "match" : "status-diff",
          ),
        );
        i++;
        j++;
        continue;
      }

      let bestCost = Number.POSITIVE_INFINITY;
      let bestDi = -1;
      let bestDj = -1;
      const maxDi = Math.min(BOUNDED_ALIGNMENT_WINDOW, m - 1 - i);

      for (let di = 0; di <= maxDi && di < bestCost; di++) {
        const positions = baselinePositions.get(currentKeys[prefix + i + di]!);
        if (!positions) continue;
        const bIdx = firstIndexAtOrAfter(positions, j);
        if (bIdx === undefined) continue;
        const dj = bIdx - j;
        if (dj <= BOUNDED_ALIGNMENT_WINDOW && di + dj < bestCost) {
          bestCost = di + dj;
          bestDi = di;
          bestDj = dj;
        }
      }

      if (bestDi >= 0 && bestDj >= 0) {
        for (let k = 0; k < bestDi; k++) {
          rows.push({
            current: current[prefix + i + k]!,
            index: rows.length,
            kind: "only-current",
          });
        }
        for (let k = 0; k < bestDj; k++) {
          rows.push({
            baseline: baseline[prefix + j + k]!,
            index: rows.length,
            kind: "only-baseline",
          });
        }
        i += bestDi;
        j += bestDj;
      } else {
        rows.push({
          current: current[prefix + i]!,
          index: rows.length,
          kind: "only-current",
        });
        rows.push({
          baseline: baseline[prefix + j]!,
          index: rows.length,
          kind: "only-baseline",
        });
        i++;
        j++;
      }
    }

    while (i < m) {
      rows.push({
        current: current[prefix + i]!,
        index: rows.length,
        kind: "only-current",
      });
      i++;
    }

    while (j < n) {
      rows.push({
        baseline: baseline[prefix + j]!,
        index: rows.length,
        kind: "only-baseline",
      });
      j++;
    }
  } else if (m > 0 && n > 0) {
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

        rows.push(
          enrichAlignedPair(
            c,
            b,
            rows.length,
            c.status === b.status ? "match" : "status-diff",
          ),
        );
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

    rows.push(
      enrichAlignedPair(
        c,
        b,
        rows.length,
        c.status === b.status ? "match" : "status-diff",
      ),
    );
  }

  return rows;
}
