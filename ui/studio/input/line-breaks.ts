const LINE_BREAK = /\r\n|\r|\n/g;

// Myers' diff costs about (length × edit size) steps and (edit size)²
// memory. One save gets MAX_DIFF_STEPS in all, shared by every run of
// changed lines it diffs, and one diff stops at MAX_EDIT_SIZE edits. A diff
// past either limit gives up, and that run's line breaks are written as new.
const MAX_DIFF_STEPS = 20_000_000;
const MAX_EDIT_SIZE = 1000;

/** What is left of the save's MAX_DIFF_STEPS. */
interface DiffBudget {
  steps: number;
}

export function hasLineBreak(value: string): boolean {
  return /[\r\n]/.test(value);
}

/**
 * Returns `value` with every line break as `\n`, which is how a browser
 * reports the value of a `<textarea>`: it reads `\r\n` and `\r` as `\n`.
 */
export function normalizeLineBreaks(value: string): string {
  return value.replace(LINE_BREAK, "\n");
}

/**
 * Turns a textarea draft (line breaks as `\n`) back into text that keeps the
 * original value's line breaks wherever the user did not touch them.
 *
 * Lines the user didn't change are matched first: the common first and last
 * lines, then, in between, lines that appear exactly once on each side and
 * keep their order. A line break between two matched lines that were
 * neighbours in the original is written back
 * exactly as stored (`\r\n`, `\r` or `\n`). Between unchanged lines, each run
 * of changed lines is matched on its own: when it has as many line breaks as
 * before, they keep their stored forms in order (so text moved across a line
 * break keeps that break); otherwise a character diff of the run decides
 * which line breaks were already there. When the draft has as many lines as
 * the original and every such unchanged line kept its place, the user only
 * edited within lines, and every line break keeps its place; when one moved
 * (a line removed in one place and another added elsewhere), a character
 * diff of everything between the common first and last lines decides. A line break the user typed uses the
 * original's style when it used only one, and `\n` otherwise.
 *
 * The result always has the draft's lines:
 * `normalizeLineBreaks(result) === draft`. A kept lone `\r` that would land
 * right before an `\n`, which would read as one `\r\n` line break, is written
 * as `\r\n`.
 */
export function restoreLineBreaks(original: string, draft: string): string {
  if (!original.includes("\r")) {
    return draft;
  }

  const originalLines: string[] = [];
  const originalBreaks: string[] = [];

  for (const [index, part] of original.split(/(\r\n|\r|\n)/).entries()) {
    if (index % 2 === 0) {
      originalLines.push(part);
    } else {
      originalBreaks.push(part);
    }
  }

  const newBreak = originalBreaks.every(
    (lineBreak) => lineBreak === originalBreaks[0],
  )
    ? originalBreaks[0]!
    : "\n";
  const draftLines = draft.split("\n");
  // The stored line break each draft line break keeps, or undefined for a
  // new one. Index j is the break between draft lines j and j + 1.
  const keptBreaks: Array<string | undefined> = Array.from({
    length: draftLines.length - 1,
  });
  const { linesMoved, matches: lineMatches } = matchUnchangedLines(
    originalLines,
    draftLines,
  );
  const budget: DiffBudget = { steps: MAX_DIFF_STEPS };
  let previousOriginal = -1;
  let previousDraft = -1;

  // Walk the unchanged lines, plus a virtual one past the end.
  for (let draftLine = 0; draftLine <= draftLines.length; draftLine += 1) {
    const originalLine =
      draftLine === draftLines.length
        ? originalLines.length
        : lineMatches[draftLine]!;

    if (originalLine === -1) {
      continue;
    }

    if (
      originalLine === previousOriginal + 1 &&
      draftLine === previousDraft + 1
    ) {
      if (previousDraft >= 0 && draftLine < draftLines.length) {
        keptBreaks[previousDraft] = originalBreaks[previousOriginal];
      }
    } else {
      keepBreaksInChangedRun(
        { breaks: originalBreaks, lines: originalLines },
        { breaks: keptBreaks, lines: draftLines },
        previousOriginal + 1,
        originalLine,
        previousDraft + 1,
        draftLine,
        budget,
        !linesMoved,
      );
    }

    previousOriginal = originalLine;
    previousDraft = draftLine;
  }

  const parts: string[] = [draftLines[0]!];

  for (let index = 0; index < keptBreaks.length; index += 1) {
    const lineBreak = keptBreaks[index] ?? newBreak;

    // A lone `\r` straight before a break that starts with `\n` would read
    // as one `\r\n` line break and lose a line.
    if (
      lineBreak.startsWith("\n") &&
      draftLines[index] === "" &&
      parts[parts.length - 2] === "\r"
    ) {
      parts[parts.length - 2] = "\r\n";
    }

    parts.push(lineBreak, draftLines[index + 1]!);
  }

  return parts.join("");
}

/**
 * Finds which line breaks of a run of changed lines were already there.
 * The run is original lines [originalStart, originalEnd) and draft lines
 * [draftStart, draftEnd), between unchanged lines (or the start and end).
 * Its line breaks include the ones joining it to the unchanged lines.
 * With `keepInOrder`, a run with as many line breaks as before keeps them
 * in order; otherwise, or when the counts differ, a character diff decides.
 */
function keepBreaksInChangedRun(
  original: { breaks: string[]; lines: string[] },
  draft: { breaks: Array<string | undefined>; lines: string[] },
  originalStart: number,
  originalEnd: number,
  draftStart: number,
  draftEnd: number,
  budget: DiffBudget,
  keepInOrder: boolean,
) {
  const originalBreaks = breakRange(
    originalStart,
    originalEnd,
    original.lines.length,
  );
  const draftBreaks = breakRange(draftStart, draftEnd, draft.lines.length);
  const originalCount = originalBreaks.last - originalBreaks.first + 1;
  const draftCount = draftBreaks.last - draftBreaks.first + 1;

  if (originalCount <= 0 || draftCount <= 0) {
    return;
  }

  if (keepInOrder && originalCount === draftCount) {
    for (let offset = 0; offset < draftCount; offset += 1) {
      draft.breaks[draftBreaks.first + offset] =
        original.breaks[originalBreaks.first + offset];
    }

    return;
  }

  // Diff the run's text, with the
  // unchanged lines at either end left empty, as they match anyway.
  const originalText = runText(
    original.lines,
    originalBreaks,
    originalStart,
    originalEnd,
  );
  const draftText = runText(draft.lines, draftBreaks, draftStart, draftEnd);
  const matches = matchSequences(originalText, draftText, budget);
  // The ordinal of each line break of the original run, by text index.
  const breakOrdinal = new Map<number, number>();
  let ordinal = 0;

  for (let index = 0; index < originalText.length; index += 1) {
    if (originalText[index] === "\n") {
      breakOrdinal.set(index, ordinal);
      ordinal += 1;
    }
  }

  ordinal = 0;

  for (let index = 0; index < draftText.length; index += 1) {
    if (draftText[index] !== "\n") {
      continue;
    }

    const match = breakOrdinal.get(matches[index]!);

    if (match !== undefined) {
      draft.breaks[draftBreaks.first + ordinal] =
        original.breaks[originalBreaks.first + match];
    }

    ordinal += 1;
  }
}

/** The line breaks touching lines [start, end): first and last index. */
function breakRange(start: number, end: number, lineCount: number) {
  return {
    first: start > 0 ? start - 1 : 0,
    last: end < lineCount ? end - 1 : end - 2,
  };
}

/**
 * The text spanning a run's line breaks, written with `\n`, with the
 * unchanged line at either end left empty.
 */
function runText(
  lines: string[],
  breaks: { first: number; last: number },
  start: number,
  end: number,
): string {
  const parts: string[] = [];

  for (let line = breaks.first; line <= breaks.last + 1; line += 1) {
    parts.push(line < start || line >= end ? "" : lines[line]!);
  }

  return parts.join("\n");
}

/**
 * For each draft line, the index of the same unchanged original line, or -1.
 * Matches the common first and last lines, then lines that appear exactly
 * once in the rest of both and keep their order (a longest increasing
 * subsequence). Repeated lines are left to `keepBreaksInChangedRun`, so a
 * line like an empty one or a repeated heading never pairs with the wrong
 * copy.
 *
 * With as many lines on both sides, the lines in between match by place
 * when every unique match kept its place. When one moved, only the common
 * first and last lines match, and `linesMoved` says so: a line equal to
 * another only by chance (`xy` edited to `y` when `y` is another line)
 * must not decide which line breaks are which.
 */
function matchUnchangedLines(
  originalLines: string[],
  draftLines: string[],
): { linesMoved: boolean; matches: Int32Array } {
  const matches = new Int32Array(draftLines.length).fill(-1);
  const shared = Math.min(originalLines.length, draftLines.length);
  let prefix = 0;

  while (prefix < shared && originalLines[prefix] === draftLines[prefix]) {
    matches[prefix] = prefix;
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < shared - prefix &&
    originalLines[originalLines.length - 1 - suffix] ===
      draftLines[draftLines.length - 1 - suffix]
  ) {
    matches[draftLines.length - 1 - suffix] = originalLines.length - 1 - suffix;
    suffix += 1;
  }

  // Lines in the middle that appear exactly once on each side.
  const counts = new Map<
    string,
    {
      draft: number;
      draftIndex: number;
      original: number;
      originalIndex: number;
    }
  >();
  const countOf = (line: string) => {
    let count = counts.get(line);

    if (!count) {
      count = { draft: 0, draftIndex: -1, original: 0, originalIndex: -1 };
      counts.set(line, count);
    }

    return count;
  };

  for (let index = prefix; index < originalLines.length - suffix; index += 1) {
    const count = countOf(originalLines[index]!);
    count.original += 1;
    count.originalIndex = index;
  }

  for (let index = prefix; index < draftLines.length - suffix; index += 1) {
    const count = countOf(draftLines[index]!);
    count.draft += 1;
    count.draftIndex = index;
  }

  // In draft order: the original index of each line unique on both sides.
  const unique: Array<{ draftIndex: number; originalIndex: number }> = [];

  for (let index = prefix; index < draftLines.length - suffix; index += 1) {
    const count = counts.get(draftLines[index]!)!;

    if (count.draft === 1 && count.original === 1) {
      unique.push({ draftIndex: index, originalIndex: count.originalIndex });
    }
  }

  // Longest run of those whose original indexes increase too.
  const tails: number[] = [];
  const previous = new Int32Array(unique.length).fill(-1);

  for (let index = 0; index < unique.length; index += 1) {
    const originalIndex = unique[index]!.originalIndex;
    let low = 0;
    let high = tails.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (unique[tails[middle]!]!.originalIndex < originalIndex) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    previous[index] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = index;
  }

  for (
    let index = tails.length > 0 ? tails[tails.length - 1]! : -1;
    index !== -1;
    index = previous[index]!
  ) {
    matches[unique[index]!.draftIndex] = unique[index]!.originalIndex;
  }

  if (originalLines.length !== draftLines.length) {
    return { linesMoved: false, matches };
  }

  // Same line count: the common first and last lines already sit at their
  // own index, so any other index means a unique line moved.
  const linesMoved = matches.some(
    (originalIndex, draftIndex) =>
      originalIndex !== -1 && originalIndex !== draftIndex,
  );

  for (let index = prefix; index < draftLines.length - suffix; index += 1) {
    matches[index] = linesMoved ? -1 : index;
  }

  return { linesMoved, matches };
}

/**
 * For each item of `b`, the index of the matching item in `a`, or -1:
 * a common start and end, then Myers' diff of the rest. When the diff would
 * go past the limits above, only the common start and end match.
 */
function matchSequences(
  a: ArrayLike<unknown>,
  b: ArrayLike<unknown>,
  budget: DiffBudget,
): Int32Array {
  const matches = new Int32Array(b.length).fill(-1);
  const shared = Math.min(a.length, b.length);
  let prefix = 0;

  while (prefix < shared && a[prefix] === b[prefix]) {
    matches[prefix] = prefix;
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < shared - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    matches[b.length - 1 - suffix] = a.length - 1 - suffix;
    suffix += 1;
  }

  diffMiddle(
    a,
    b,
    prefix,
    a.length - suffix,
    prefix,
    b.length - suffix,
    matches,
    budget,
  );

  return matches;
}

/**
 * Myers' diff of a[aStart, aEnd) and b[bStart, bEnd), writing matches into
 * `matches`, and charging its work to `budget`. Does nothing when it would
 * go past the limits above, even partway through a step. Exported for tests.
 */
export function diffMiddle(
  a: ArrayLike<unknown>,
  b: ArrayLike<unknown>,
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  matches: Int32Array,
  budget: DiffBudget,
) {
  const aLength = aEnd - aStart;
  const bLength = bEnd - bStart;
  const total = aLength + bLength;

  if (aLength === 0 || bLength === 0) {
    return;
  }

  const maxEdits = Math.min(total, MAX_EDIT_SIZE);
  // furthest[center + k]: the furthest x reached on diagonal k = x - y.
  const center = maxEdits + 1;
  const furthest = new Int32Array(2 * maxEdits + 3);
  // Before each step, the part of `furthest` that step reads (diagonals
  // -edits - 1 to edits + 1), for walking the path back afterwards.
  const history: Int32Array[] = [];

  for (let edits = 0; edits <= maxEdits; edits += 1) {
    // This step's diagonals and the copy of them for walking back.
    budget.steps -= 2 * edits + 3;

    if (budget.steps < 0) {
      return;
    }

    history.push(furthest.slice(center - edits - 1, center + edits + 2));

    for (let k = -edits; k <= edits; k += 2) {
      let x =
        k === -edits ||
        (k !== edits && furthest[center + k - 1]! < furthest[center + k + 1]!)
          ? furthest[center + k + 1]!
          : furthest[center + k - 1]! + 1;
      let y = x - k;

      const snakeStart = x;

      while (x < aLength && y < bLength && a[aStart + x] === b[bStart + y]) {
        x += 1;
        y += 1;
      }

      budget.steps -= x - snakeStart;

      if (budget.steps < 0) {
        return;
      }

      furthest[center + k] = x;

      if (x >= aLength && y >= bLength) {
        walkBack(history, edits, aLength, bLength, (matchX, matchY) => {
          matches[bStart + matchY] = aStart + matchX;
        });

        return;
      }
    }
  }
}

function walkBack(
  history: Int32Array[],
  edits: number,
  endX: number,
  endY: number,
  onMatch: (x: number, y: number) => void,
) {
  let x = endX;
  let y = endY;

  for (let step = edits; step > 0; step -= 1) {
    // Diagonal k of the snapshot taken before this step.
    const before = history[step]!;
    const at = (k: number) => before[k + step + 1]!;
    const k = x - y;
    const previousK =
      k === -step || (k !== step && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const previousX = at(previousK);
    const previousY = previousX - previousK;

    while (x > previousX && y > previousY) {
      x -= 1;
      y -= 1;
      onMatch(x, y);
    }

    x = previousX;
    y = previousY;
  }

  // The first stretch of the path, before any edit, is all matches.
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    onMatch(x, y);
  }
}
