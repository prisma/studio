/**
 * Script start from a Chrome trace: main-thread time spent compiling and
 * evaluating JavaScript while the page loads. Background parsing (script
 * streaming) is not counted, because it does not block the page.
 */

export const SCRIPT_START_TRACE_CATEGORIES = [
  "devtools.timeline",
  "v8",
  "v8.execute",
  "disabled-by-default-devtools.timeline",
];

const SCRIPT_EVENTS = new Set([
  "EvaluateScript",
  "v8.compile",
  "v8.compileModule",
  "v8.evaluateModule",
]);

interface TraceEvent {
  args?: { name?: string };
  dur?: number;
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
}

/**
 * Sums the duration of script compile and evaluate events on the renderer
 * main thread that ran the most of them. Nested events (an evaluation that
 * compiles lazily) are counted once.
 */
export function scriptStartMsFromTrace(trace: unknown): number {
  const events = getEvents(trace);
  const mainThreads = new Set(
    events
      .filter(
        (event) =>
          event.ph === "M" &&
          event.name === "thread_name" &&
          event.args?.name === "CrRendererMain",
      )
      .map((event) => `${event.pid}:${event.tid}`),
  );
  const byThread = new Map<string, Array<{ end: number; start: number }>>();

  for (const event of events) {
    const thread = `${event.pid}:${event.tid}`;

    if (
      event.ph !== "X" ||
      !SCRIPT_EVENTS.has(event.name) ||
      !mainThreads.has(thread) ||
      typeof event.dur !== "number"
    ) {
      continue;
    }

    const spans = byThread.get(thread) ?? [];
    spans.push({ end: event.ts + event.dur, start: event.ts });
    byThread.set(thread, spans);
  }

  let best = 0;

  for (const spans of byThread.values()) {
    best = Math.max(best, unionDurationUs(spans));
  }

  return best / 1000;
}

function unionDurationUs(spans: Array<{ end: number; start: number }>): number {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let total = 0;
  let current: { end: number; start: number } | null = null;

  for (const span of sorted) {
    if (current && span.start <= current.end) {
      current.end = Math.max(current.end, span.end);
      continue;
    }

    if (current) {
      total += current.end - current.start;
    }

    current = { ...span };
  }

  return total + (current ? current.end - current.start : 0);
}

function getEvents(trace: unknown): TraceEvent[] {
  if (Array.isArray(trace)) {
    return trace as TraceEvent[];
  }

  if (
    typeof trace === "object" &&
    trace !== null &&
    Array.isArray((trace as { traceEvents?: unknown }).traceEvents)
  ) {
    return (trace as { traceEvents: TraceEvent[] }).traceEvents;
  }

  throw new Error("Not a Chrome trace");
}
