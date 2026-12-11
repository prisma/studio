import { containsPayloadMarker } from "./history-grouping";

/**
 * Suggestions for the input of a new Workflow run, from the inputs of recent
 * runs of the same Workflow Type. An input is the list of arguments, so a
 * sample is a JSON array.
 */

const MAX_OPTIONS = 12;
const MAX_LABEL_LENGTH = 64;

export interface InputContext {
  /** The end of the text a suggestion replaces. */
  from: number;
  /** True when a colon already follows the key under the cursor. */
  hasColon: boolean;
  kind: "key" | "none" | "value";
  /**
   * Where the cursor is: the keys from the list of arguments down. An argument
   * is its position in the list; an item of any other array is `*`.
   */
  path: string[];
  /** The keys the object under the cursor has already. */
  presentKeys: string[];
  to: number;
  /** What the user typed of the key or value, without its opening quote. */
  typed: string;
}

interface Frame {
  index: number;
  isArray: boolean;
  key: string | null;
  keys: string[];
  state: "colon" | "comma" | "key" | "value";
}

type IndexSegment = ["a", number | "*"] | ["k", string];

function pathOf(frames: Frame[], withLast: boolean): string[] {
  return frames.flatMap((frame, depth) => {
    if (!withLast && depth === frames.length - 1) {
      return [];
    }

    return frame.isArray
      ? [depth === 0 ? String(frame.index) : "*"]
      : [frame.key ?? ""];
  });
}

function indexPathOf(frames: Frame[], withLast: boolean): IndexSegment[] {
  return frames.flatMap((frame, depth): IndexSegment[] => {
    if (!withLast && depth === frames.length - 1) {
      return [];
    }

    return frame.isArray
      ? [["a", depth === 0 ? frame.index : "*"]]
      : [["k", frame.key ?? ""]];
  });
}

function decodeJsonString(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === "string" ? parsed : raw.slice(1, -1);
  } catch {
    return raw.slice(1, -1);
  }
}

/**
 * Decodes complete JSON string escapes in a typed prefix so matching compares
 * decoded characters against decoded sample values, while tolerating an
 * incomplete trailing escape as the user types.
 */
function decodePartialJsonString(raw: string): string {
  let out = "";
  let index = 0;

  while (index < raw.length) {
    const char = raw[index]!;

    if (char !== "\\") {
      out += char;
      index++;
      continue;
    }

    if (index + 1 >= raw.length) {
      // Incomplete trailing backslash while typing.
      break;
    }

    const next = raw[index + 1]!;

    switch (next) {
      case '"':
      case "\\":
      case "/":
        out += next;
        index += 2;
        break;
      case "b":
        out += "\b";
        index += 2;
        break;
      case "f":
        out += "\f";
        index += 2;
        break;
      case "n":
        out += "\n";
        index += 2;
        break;
      case "r":
        out += "\r";
        index += 2;
        break;
      case "t":
        out += "\t";
        index += 2;
        break;
      case "u": {
        const tail = raw.slice(index + 2);

        if (/^[0-9a-fA-F]{4}/.test(tail)) {
          out += String.fromCharCode(Number.parseInt(tail.slice(0, 4), 16));
          index += 6;
        } else if (/^[0-9a-fA-F]{0,3}$/.test(tail)) {
          // Incomplete \uXXXX escape while typing.
          index = raw.length;
        } else {
          out += char;
          index++;
        }
        break;
      }
      default:
        out += char;
        index++;
        break;
    }
  }

  return out;
}

/**
 * Checks whether the text after `:` begins with a plausible JSON value (or an
 * empty slot before `,`/`}`/EOF) that ends at a valid object-member delimiter.
 */
function hasPlausibleJsonValueAfterColon(afterColon: string): boolean {
  const rest = afterColon.trimStart();

  if (rest.length === 0 || rest[0] === "," || rest[0] === "}") {
    return true;
  }

  let end = -1;

  if (rest[0] === '"') {
    let i = 1;

    while (i < rest.length && rest[i] !== '"') {
      i += rest[i] === "\\" ? 2 : 1;
    }

    if (i >= rest.length) {
      return true;
    }

    end = i + 1;
  } else if (rest[0] === "{" || rest[0] === "[") {
    let depth = 0;
    let inString = false;

    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i]!;

      if (inString) {
        if (ch === "\\") {
          i++;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === "{" || ch === "[") {
        depth++;
      } else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }

    if (end === -1) {
      return true;
    }
  } else {
    const match =
      /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
        rest,
      );

    if (!match) {
      return false;
    }

    end = match[0].length;
  }

  const next = rest.slice(end).trimStart()[0];

  return next === undefined || next === "," || next === "}";
}

/** Finds the replacement end offset for an open JSON string or primitive token. */
function findTokenEnd(
  text: string,
  cursor: number,
  open: { isString: boolean; resumeAt: number; start: number } | null,
  isKey: boolean,
): number {
  if (!open) {
    return cursor;
  }

  if (!open.isString) {
    let end = cursor;

    while (end < text.length && !/[\s,:{}[\]"]/.test(text[end]!)) {
      end++;
    }

    return end;
  }

  // When completing an object key with the cursor between `\` and `"` (e.g.
  // `[{"pl\|":old": 3}]` vs `[{"pl\|": ",old"}]`), prefer the full valid key
  // token when one exists, and fall back to incomplete-escape recovery when
  // the quote at `cursor` was the key's closing quote before an existing value.
  const isAmbiguousKeyEscape =
    isKey && open.resumeAt > cursor && text[cursor] === '"';
  const cursorAfterQuote = isAmbiguousKeyEscape
    ? text.slice(cursor + 1).trimStart()
    : "";
  const cursorEndsKeyWithValue =
    isAmbiguousKeyEscape &&
    cursorAfterQuote[0] === ":" &&
    hasPlausibleJsonValueAfterColon(cursorAfterQuote.slice(1));

  // Scan from `resumeAt` (which may be `cursor + 1` if `cursor` sits after `\`)
  // to the closing quote on the same line, respecting JSON escapes.
  let scan = open.resumeAt;

  while (scan < text.length && text[scan] !== "\n" && text[scan] !== "\r") {
    const ch = text[scan]!;

    if (ch === "\\") {
      scan += 2;
      continue;
    }

    if (ch === '"') {
      const afterScan = text.slice(scan + 1).trimStart();
      const afterQuote = afterScan[0];

      // Only treat this quote as the closing quote of the current string if it
      // ends at a JSON delimiter or end of input (not the opening quote of a
      // following sibling property when the current string is unclosed).
      if (isAmbiguousKeyEscape) {
        if (
          (afterQuote === ":" &&
            hasPlausibleJsonValueAfterColon(afterScan.slice(1))) ||
          ((afterQuote === undefined || afterQuote === "}") &&
            !cursorEndsKeyWithValue)
        ) {
          return scan + 1;
        }
      } else if (
        afterQuote === undefined ||
        afterQuote === ":" ||
        afterQuote === "," ||
        afterQuote === "}" ||
        afterQuote === "]"
      ) {
        return scan + 1;
      }

      break;
    }

    scan++;
  }

  // If the cursor sits right between a trailing `\` and the string's original
  // closing quote (e.g. `"a\|"` while typing an escape), include that closing
  // quote when no later closing quote exists on the line.
  if (open.resumeAt > cursor && text[cursor] === '"') {
    const afterQuote = text.slice(cursor + 1).trimStart()[0];

    if (
      afterQuote === undefined ||
      afterQuote === ":" ||
      afterQuote === "," ||
      afterQuote === "}" ||
      afterQuote === "]"
    ) {
      return cursor + 1;
    }
  }

  // Unclosed string: only consume trailing non-delimiter characters so we do
  // not eat into following delimiters or properties.
  let end = cursor;

  while (end < text.length && !/[\s,:{}[\]"]/.test(text[end]!)) {
    end++;
  }

  return end;
}

function hasExistingValueAhead(text: string, from: number): boolean {
  const next = text.slice(from).trimStart()[0];

  return next !== undefined && next !== "," && next !== "}" && next !== "]";
}

/** Collects sibling keys that appear after the cursor in the same JSON object. */
function scanRemainingObjectKeys(
  text: string,
  start: number,
  initialState: "colon" | "key",
): string[] {
  const keys: string[] = [];
  let index = start;
  let depth = 0;
  let state: "colon" | "comma" | "key" | "value" = initialState;

  while (index < text.length) {
    const char = text[index]!;

    if (/\s/.test(char)) {
      index++;
    } else if (char === '"') {
      let end = index + 1;

      while (end < text.length && text[end] !== '"') {
        end += text[end] === "\\" ? 2 : 1;
      }

      if (end >= text.length) {
        break;
      }

      if (depth === 0) {
        if (state === "key") {
          keys.push(decodeJsonString(text.slice(index, end + 1)));
          state = "colon";
        } else {
          state = "comma";
        }
      }

      index = end + 1;
    } else if (char === "{" || char === "[") {
      depth++;
      index++;
    } else if (char === "}" || char === "]") {
      if (depth === 0) {
        break;
      }

      depth--;

      if (depth === 0) {
        state = "comma";
      }

      index++;
    } else if (depth === 0 && char === ":") {
      state = "value";
      index++;
    } else if (depth === 0 && char === ",") {
      state = "key";
      index++;
    } else {
      let end = index + 1;

      while (end < text.length && !/[\s,:{}[\]"]/.test(text[end]!)) {
        end++;
      }

      if (depth === 0) {
        state = "comma";
      }

      index = end;
    }
  }

  return keys;
}

interface ScannedInputContext {
  context: InputContext;
  isStringToken: boolean;
  pathKey: string;
}

function scanInputContext(text: string, cursor: number): ScannedInputContext {
  const frames: Frame[] = [];
  let open: { isString: boolean; resumeAt: number; start: number } | null =
    null;
  let index = 0;

  while (index < cursor) {
    const char = text[index]!;
    const top = frames.at(-1);

    if (/\s/.test(char)) {
      index++;
    } else if (char === '"') {
      let end = index + 1;

      while (end < cursor && text[end] !== '"') {
        end += text[end] === "\\" ? 2 : 1;
      }

      if (end >= cursor) {
        open = { isString: true, resumeAt: end, start: index };
        break;
      }

      if (top && !top.isArray && top.state === "key") {
        top.key = decodeJsonString(text.slice(index, end + 1));
        top.keys.push(top.key);
        top.state = "colon";
      } else if (top) {
        top.state = "comma";
      }

      index = end + 1;
    } else if (char === "{" || char === "[") {
      frames.push({
        index: 0,
        isArray: char === "[",
        key: null,
        keys: [],
        state: char === "[" ? "value" : "key",
      });
      index++;
    } else if (char === "}" || char === "]") {
      frames.pop();

      const parent = frames.at(-1);

      if (parent) {
        parent.state = "comma";
      }

      index++;
    } else if (char === ":") {
      if (top) {
        top.state = "value";
      }

      index++;
    } else if (char === ",") {
      if (top?.isArray) {
        top.index++;
        top.state = "value";
      } else if (top) {
        top.key = null;
        top.state = "key";
      }

      index++;
    } else {
      // A number, true, false or null, or the start of one.
      let end = index;

      while (end < cursor && !/[\s,:{}[\]"]/.test(text[end]!)) {
        end++;
      }

      if (end >= cursor) {
        open = { isString: false, resumeAt: end, start: index };
        break;
      }

      if (top) {
        top.state = "comma";
      }

      index = end;
    }
  }

  const top = frames.at(-1);
  const from = open?.start ?? cursor;
  const isStringToken = open?.isString ?? false;
  const typed = open
    ? text.slice(open.start + (open.isString ? 1 : 0), cursor)
    : "";
  const isKey = Boolean(top && !top.isArray && top.state === "key");
  const to = findTokenEnd(text, cursor, open, isKey);
  const base = { from, presentKeys: [] as string[], to, typed };
  const none = (overrideBase: typeof base = base): ScannedInputContext => ({
    context: { ...overrideBase, hasColon: false, kind: "none", path: [] },
    isStringToken,
    pathKey: "[]",
  });

  if (!top) {
    // Outside every bracket: offer a whole argument list only in a blank
    // document, or replace an existing empty `[]` list.
    const before = text.slice(0, from).trim();
    const after = text.slice(to).trim();

    if (frames.length === 0 && before === "") {
      if (after === "") {
        return {
          context: { ...base, hasColon: false, kind: "value", path: [] },
          isStringToken,
          pathKey: JSON.stringify([]),
        };
      }

      if (!open && /^\[\s*\]$/.test(after)) {
        return {
          context: {
            ...base,
            from: 0,
            hasColon: false,
            kind: "value",
            path: [],
            to: text.length,
          },
          isStringToken,
          pathKey: JSON.stringify([]),
        };
      }
    }

    return none();
  }

  if (top.isArray) {
    if (top.state !== "value" || (!open && hasExistingValueAhead(text, to))) {
      return none();
    }

    return {
      context: {
        ...base,
        hasColon: false,
        kind: "value",
        path: pathOf(frames, true),
      },
      isStringToken,
      pathKey: JSON.stringify(indexPathOf(frames, true)),
    };
  }

  if (top.state === "key") {
    const remaining = text.slice(to);
    const hasColon = /^\s*:/.test(remaining);
    const nextChar = remaining.trimStart()[0];
    const hasValidKeyEnd =
      hasColon ||
      nextChar === undefined ||
      nextChar === "}" ||
      nextChar === ",";

    // Do not insert a key before another property when no separating comma
    // exists, because that would produce invalid adjacent properties.
    if (!hasValidKeyEnd) {
      return none();
    }

    const afterKeys = scanRemainingObjectKeys(
      text,
      to,
      hasColon ? "colon" : "key",
    );

    return {
      context: {
        ...base,
        hasColon,
        kind: "key",
        path: pathOf(frames, false),
        presentKeys: Array.from(new Set([...top.keys, ...afterKeys])),
      },
      isStringToken,
      pathKey: JSON.stringify(indexPathOf(frames, false)),
    };
  }

  if (top.state === "value" && (open || !hasExistingValueAhead(text, to))) {
    return {
      context: {
        ...base,
        hasColon: false,
        kind: "value",
        path: pathOf(frames, true),
      },
      isStringToken,
      pathKey: JSON.stringify(indexPathOf(frames, true)),
    };
  }

  return none();
}

/**
 * Reads JSON text up to the cursor and says whether the cursor is where a key
 * or a value goes, and where in the input that is. The text need not be valid:
 * the user is in the middle of writing it.
 */
export function inputContextAt(text: string, cursor: number): InputContext {
  return scanInputContext(text, cursor).context;
}

interface ValueFact {
  count: number;
  json: string;
  value: unknown;
}

interface PathFacts {
  /** How many samples have each key in the object at this path. */
  keys: Map<string, number>;
  /** How many samples have an object at this path. */
  objectCount: number;
  /** The distinct values at this path, keyed by canonical JSON. */
  values: Map<string, ValueFact>;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

interface SampleIndex {
  editableCount: number;
  index: Map<string, PathFacts>;
}

const sampleIndexCache = new WeakMap<unknown[][], SampleIndex>();

/** What the samples hold at every path, counted once per editable sample. */
function indexSamples(samples: unknown[][]): SampleIndex {
  const index = new Map<string, PathFacts>();
  let editableCount = 0;

  for (const sample of samples) {
    if (containsPayloadMarker(sample)) {
      continue;
    }

    editableCount++;
    const seen = new Set<string>();
    const once = (mark: string, count: () => void) => {
      if (!seen.has(mark)) {
        seen.add(mark);
        count();
      }
    };
    const factsOf = (path: IndexSegment[]) => {
      const id = JSON.stringify(path);
      let facts = index.get(id);

      if (!facts) {
        facts = { keys: new Map(), objectCount: 0, values: new Map() };
        index.set(id, facts);
      }

      return { facts, id };
    };
    const visit = (value: unknown, path: IndexSegment[]) => {
      const { facts, id } = factsOf(path);
      const json = JSON.stringify(value);

      if (json !== undefined) {
        const canonical = canonicalJson(value);

        once(`v\n${id}\n${canonical}`, () => {
          const existing = facts.values.get(canonical);

          if (existing) {
            existing.count++;
          } else {
            facts.values.set(canonical, { count: 1, json, value });
          }
        });
      }

      if (Array.isArray(value)) {
        value.forEach((item, position) =>
          visit(item, [...path, ["a", path.length === 0 ? position : "*"]]),
        );
      } else if (value !== null && typeof value === "object") {
        once(`o\n${id}`, () => facts.objectCount++);

        for (const [key, child] of Object.entries(value)) {
          once(`k\n${id}\n${key}`, () =>
            facts.keys.set(key, (facts.keys.get(key) ?? 0) + 1),
          );
          visit(child, [...path, ["k", key]]);
        }
      }
    };

    visit(sample, []);
  }

  return { editableCount, index };
}

function getSampleIndex(samples: unknown[][]): SampleIndex {
  const cached = sampleIndexCache.get(samples);

  if (cached) {
    return cached;
  }

  const built = indexSamples(samples);

  sampleIndexCache.set(samples, built);

  return built;
}

export interface InputCompletion {
  /** How many of the recent runs have this key or value. */
  detail: string;
  /** The text that replaces `from` to `to`. */
  insert: string;
  kind: "key" | "value";
  label: string;
}

export interface InputCompletions {
  from: number;
  options: InputCompletion[];
  to: number;
}

function matches(candidate: string, typed: string): number {
  const text = candidate.toLowerCase();
  const needle = typed.toLowerCase();

  return text.startsWith(needle) ? 0 : text.includes(needle) ? 1 : -1;
}

function shorten(text: string): string {
  return text.length > MAX_LABEL_LENGTH
    ? `${text.slice(0, MAX_LABEL_LENGTH - 1)}…`
    : text;
}

/**
 * What to offer at the cursor: the keys that recent runs have in the object
 * under the cursor and this input lacks, or the values that recent runs have
 * at this place. The most common come first.
 */
export function suggestInputCompletions(args: {
  cursor: number;
  samples: unknown[][];
  text: string;
}): InputCompletions | null {
  const { cursor, samples, text } = args;
  const { context, isStringToken, pathKey } = scanInputContext(text, cursor);
  const { editableCount, index } = getSampleIndex(samples);
  const facts = context.kind === "none" ? undefined : index.get(pathKey);

  if (!facts || editableCount === 0) {
    return null;
  }

  const typedPrefix = isStringToken
    ? decodePartialJsonString(context.typed)
    : context.typed;
  const candidates =
    context.kind === "key"
      ? [...facts.keys]
          .filter(([key]) => !context.presentKeys.includes(key))
          .map(([key, count]) => ({
            count,
            item: key,
            rank: matches(key, typedPrefix),
            value: undefined as unknown,
          }))
      : [...facts.values.values()].map(({ count, json, value }) => ({
          count,
          item: json,
          // A text value is matched by what it says, without its quotes.
          rank: matches(typeof value === "string" ? value : json, typedPrefix),
          value,
        }));
  const options = candidates
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.count - a.count)
    .slice(0, MAX_OPTIONS)
    .map<InputCompletion>(({ count, item, value }) => ({
      detail: `${count} of ${editableCount} runs`,
      insert:
        context.kind === "key"
          ? `${JSON.stringify(item)}${context.hasColon ? "" : ": "}`
          : context.path.length === 0
            ? JSON.stringify(value, null, 2)
            : item,
      kind: context.kind as "key" | "value",
      label: context.kind === "key" ? item : shorten(item),
    }));

  return options.length > 0
    ? { from: context.from, options, to: context.to }
    : null;
}

export interface InputDifferences {
  /** Keys that every recent run passes and this input does not. */
  missing: string[];
  /** Keys of this input that no recent run passes. */
  unknown: string[];
}

/**
 * Compares the keys of each argument with the same argument of recent runs. A
 * key that all of them pass and this input lacks is likely forgotten; a key
 * that none of them passes is likely misspelled.
 */
export function compareInputWithSamples(
  input: unknown[],
  samples: unknown[][],
): InputDifferences {
  const { editableCount, index } = getSampleIndex(samples);
  const differences: InputDifferences = { missing: [], unknown: [] };

  if (editableCount === 0) {
    return differences;
  }

  input.forEach((argument, position) => {
    const facts = index.get(JSON.stringify([["a", position]]));

    if (
      !facts ||
      facts.objectCount === 0 ||
      argument === null ||
      typeof argument !== "object" ||
      Array.isArray(argument)
    ) {
      return;
    }

    const name = (key: string) =>
      input.length > 1 ? `${key} (argument ${position + 1})` : key;

    for (const [key, count] of facts.keys) {
      if (count === editableCount && !Object.hasOwn(argument, key)) {
        differences.missing.push(name(key));
      }
    }

    for (const key of Object.keys(argument)) {
      if (!facts.keys.has(key)) {
        differences.unknown.push(name(key));
      }
    }
  });

  return differences;
}
