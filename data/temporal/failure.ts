import type { TemporalFailureInfo } from "./types";

/** One line of a stack trace: a call, and where its code is. */
export interface StackFrame {
  column?: number;
  file?: string;
  functionName?: string;
  /** True for code the user did not write: an SDK, a dependency, the runtime. */
  isLibrary: boolean;
  line?: number;
  raw: string;
}

const LIBRARY_PATH_MARKS = [
  "node_modules/",
  "node:",
  "bun:",
  "@temporalio/",
  "site-packages/",
  "/lib/python",
  "go.temporal.io/",
  "/go/pkg/mod/",
  "/usr/local/go/",
];

type StackFrameFormat = "go" | "java" | "js" | "python";

const JAVA_LIBRARY_SYMBOL_PREFIXES = [
  "io.temporal.",
  "java.base/",
  "java.",
  "jdk.",
];

const GO_LIBRARY_SYMBOL_PREFIXES = ["go.temporal.io/"];

const NATIVE_FILES = new Set(["<anonymous>", "native", "[native code]"]);

function isLibrarySymbol(
  functionName: string | undefined,
  format: StackFrameFormat,
): boolean {
  if (!functionName) {
    return false;
  }

  if (format === "java") {
    // Strip optional Java classloader/module prefix (e.g. `java.base@17/jdk.internal...`, `app//pkg.Cls.m`).
    const afterModule = functionName.includes("/")
      ? functionName.slice(functionName.lastIndexOf("/") + 1)
      : functionName;

    return JAVA_LIBRARY_SYMBOL_PREFIXES.some(
      (prefix) =>
        functionName.startsWith(prefix) || afterModule.startsWith(prefix),
    );
  }

  if (format === "go") {
    return GO_LIBRARY_SYMBOL_PREFIXES.some((prefix) =>
      functionName.startsWith(prefix),
    );
  }

  return false;
}

function isLibraryFrame(
  file: string | undefined,
  format: StackFrameFormat,
  functionName?: string,
) {
  if (file === undefined) {
    return true;
  }

  const trimmedFile = file.trim();

  if (NATIVE_FILES.has(trimmedFile)) {
    return true;
  }

  const normalizedFile = trimmedFile.replaceAll("\\", "/");

  return (
    LIBRARY_PATH_MARKS.some((mark) => normalizedFile.includes(mark)) ||
    isLibrarySymbol(functionName, format)
  );
}

function frameOf(
  raw: string,
  format: StackFrameFormat,
  functionName: string | undefined,
  file: string | undefined,
  line?: string,
  column?: string,
): StackFrame {
  const name = functionName?.replace(/^async /, "").trim();

  return {
    ...(column ? { column: Number(column) } : {}),
    ...(file ? { file } : {}),
    ...(name ? { functionName: name } : {}),
    isLibrary: isLibraryFrame(file, format, name),
    ...(line ? { line: Number(line) } : {}),
    raw,
  };
}

function stripGoTrailingArgs(line: string | undefined): string | undefined {
  const trimmed = line?.trim();

  if (!trimmed || !trimmed.endsWith(")")) {
    return trimmed;
  }

  let depth = 0;

  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i];

    if (ch === ")") {
      depth += 1;
    } else if (ch === "(") {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(0, i);
      }
    }
  }

  return trimmed;
}

/**
 * Reads the frames of a stack trace as the Temporal SDKs write it: JavaScript
 * and TypeScript (`at fn (file:1:2)`), Python (`File "x.py", line 1, in fn`),
 * Java (`at pkg.Class.method(File.java:1)` or `pkg.Class.method(File.java:1)`)
 * and Go (the function on one line, `file.go:1` on the next). A line that is no
 * frame, such as the message at the top, is left out.
 */
export function parseStackTrace(stackTrace: string | undefined): StackFrame[] {
  const lines = (stackTrace ?? "").split("\n");
  const frames: StackFrame[] = [];

  lines.forEach((line, index) => {
    const raw = line.trim();
    const javaScriptNamed = /^at (.+?) \((.+):(\d+):(\d+)\)$/.exec(raw);
    const javaScriptBare = !javaScriptNamed
      ? /^at (.+):(\d+):(\d+)$/.exec(raw)
      : null;
    const java =
      /^(?:at )?((?:[\w.$@-]+\/+)*[\w.$<>]+\.[\w$<>]+)\(([^:()]+):(\d+)\)$/.exec(
        raw,
      );
    const python = /^File "([^"]+)", line (\d+), in (.+)$/.exec(raw);
    const go = /^(\/?[^\s:]+\.go):(\d+)(?: \+0x[0-9a-f]+)?$/.exec(raw);

    if (javaScriptNamed) {
      frames.push(
        frameOf(
          raw,
          "js",
          javaScriptNamed[1],
          javaScriptNamed[2],
          javaScriptNamed[3],
          javaScriptNamed[4],
        ),
      );
    } else if (javaScriptBare) {
      frames.push(
        frameOf(
          raw,
          "js",
          undefined,
          javaScriptBare[1],
          javaScriptBare[2],
          javaScriptBare[3],
        ),
      );
    } else if (java) {
      frames.push(frameOf(raw, "java", java[1], java[2], java[3]));
    } else if (python) {
      frames.push(frameOf(raw, "python", python[3], python[1], python[2]));
    } else if (go) {
      // Go writes the function on the line before the file.
      const functionName = stripGoTrailingArgs(lines[index - 1]);

      frames.push(frameOf(raw, "go", functionName, go[1], go[2]));
    }
  });

  return frames;
}

function causeChainOf(failure: TemporalFailureInfo): TemporalFailureInfo[] {
  const chain: TemporalFailureInfo[] = [];
  const seen = new Set<TemporalFailureInfo>();
  let current: TemporalFailureInfo | undefined = failure;

  while (current && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = current.cause;
  }

  return chain;
}

/** The failure at the end of the chain of causes: the one that holds the reason. */
export function rootCauseOf(failure: TemporalFailureInfo): TemporalFailureInfo {
  const chain = causeChainOf(failure);

  return chain.at(-1) ?? failure;
}

/**
 * The frame in the user's own code where a failure was thrown: the first frame
 * of the deepest cause that is not library code. Studio does not have the
 * Worker's source, so the function, file and line are the most it can name.
 */
export function failureOrigin(failure: TemporalFailureInfo): StackFrame | null {
  const chain = causeChainOf(failure);

  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const frames = userFrames(chain[i]?.stackTrace);

    if (frames.length > 0) {
      return frames[0] ?? null;
    }
  }

  return null;
}

const APPLICATION_FAILURE_FACTORIES = new Set([
  "create",
  "fromError",
  "nonRetryable",
  "retryable",
]);

function isQualifiedApplicationFailureFactory(
  functionName: string | undefined,
): boolean {
  if (!functionName) {
    return false;
  }

  const dot = functionName.lastIndexOf(".");
  if (dot <= 0) {
    return false;
  }

  const owner = functionName.slice(0, dot);
  const method = functionName.slice(dot + 1);

  return (
    owner === "ApplicationFailure" && APPLICATION_FAILURE_FACTORIES.has(method)
  );
}

/**
 * The frames of a stack trace in the user's own code. Workflow code runs from
 * one bundled file, so no path marks the SDK there: qualified
 * `ApplicationFailure` factory frames at the top are skipped, or at most one
 * leading unqualified factory frame when the bundle strips class qualifiers.
 * Python tracebacks list callers before the throwing frame, so they are
 * reversed to keep the throwing frame first.
 */
function userFrames(stackTrace: string | undefined): StackFrame[] {
  const frames = parseStackTrace(stackTrace);
  const isPythonStack =
    frames.length > 0 &&
    frames.every((frame) => frame.raw.startsWith('File "'));
  const isApplicationFailure = /^\s*ApplicationFailure\b/.test(
    stackTrace ?? "",
  );
  let start = 0;
  let skippedFactory = false;

  while (start < frames.length) {
    const frame = frames[start]!;

    if (frame.isLibrary) {
      start += 1;
      continue;
    }

    if (
      isApplicationFailure &&
      isQualifiedApplicationFailureFactory(frame.functionName)
    ) {
      start += 1;
      skippedFactory = true;
      continue;
    }

    if (
      isApplicationFailure &&
      !skippedFactory &&
      APPLICATION_FAILURE_FACTORIES.has(frame.functionName ?? "")
    ) {
      start += 1;
      skippedFactory = true;
    }

    break;
  }

  const user = frames.slice(start).filter((frame) => !frame.isLibrary);

  return isPythonStack ? user.reverse() : user;
}

/** The last parts of a path, which name the file without the deploy directory. */
export function shortenPath(file: string, parts = 3): string {
  const segments = file.replace(/^file:\/\//, "").split(/[\\/]/);

  return segments.length > parts ? segments.slice(-parts).join("/") : file;
}

const RETRY_STATES = new Map<string, string>([
  ["CANCEL_REQUESTED", "Not retried: a cancellation was requested."],
  ["INTERNAL_SERVER_ERROR", "Not retried: the server had an internal error."],
  ["IN_PROGRESS", "The server retries it."],
  [
    "MAXIMUM_ATTEMPTS_REACHED",
    "Not retried: it reached the maximum number of attempts.",
  ],
  [
    "NON_RETRYABLE_FAILURE",
    "Not retried: the failure is marked non-retryable.",
  ],
  ["RETRY_POLICY_NOT_SET", "Not retried: it has no Retry Policy."],
  [
    "TIMEOUT",
    "Not retried: its timeout expired, or the next retry would exceed it.",
  ],
]);

/** Why the server did or did not retry, from the `retryState` of a failure. */
export function describeRetryState(
  retryState: string | undefined,
): string | undefined {
  return retryState ? RETRY_STATES.get(retryState) : undefined;
}
