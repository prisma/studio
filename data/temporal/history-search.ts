import type {
  TemporalExecutionDetail,
  TemporalFailureInfo,
  TemporalGroupedSpan,
  TemporalHistoryEvent,
} from "./types";

export interface HistorySearchMatch {
  eventId?: number;
  field: string;
  id: string;
  /** Dot/bracket path inside a JSON payload, when matched inside a payload tree. */
  jsonPath?: string;
  preview: string;
  scope: "workflow" | "span" | "raw-event";
  spanId?: string;
}

export interface HistorySearchResult {
  matches: HistorySearchMatch[];
  matchingEventIds: Set<number>;
  matchingSpanIds: Set<string>;
  /** For each spanId (or `"workflow:input"`, `"workflow:result"`, `"workflow:memo"`), the ancestor JSON paths to auto-expand. */
  pathsByTarget: Map<string, Set<string>>;
}

function snippetAround(text: string, needleLower: string, maxLen = 96): string {
  const idx = text.toLowerCase().indexOf(needleLower);
  if (idx < 0) {
    return text.slice(0, maxLen);
  }
  const half = Math.floor((maxLen - needleLower.length) / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

function recordAncestors(
  map: Map<string, Set<string>>,
  target: string,
  segments: string[],
): void {
  let set = map.get(target);
  if (!set) {
    set = new Set<string>();
    map.set(target, set);
  }
  let acc = "";
  for (const seg of segments) {
    acc = acc ? (seg.startsWith("[") ? `${acc}${seg}` : `${acc}.${seg}`) : seg;
    set.add(acc);
  }
}

function searchValueTree(args: {
  maxDepth?: number;
  maxMatches: number;
  needleLower: string;
  onMatch: (path: string, segments: string[], text: string) => void;
  value: unknown;
}): void {
  const { value, needleLower, onMatch, maxDepth = 8, maxMatches } = args;
  let found = 0;

  const walk = (node: unknown, segments: string[], depth: number): void => {
    if (found >= maxMatches || node === undefined) {
      return;
    }
    if (node === null || typeof node !== "object") {
      const text = String(node);
      if (text.toLowerCase().includes(needleLower)) {
        found++;
        onMatch(formatSegments(segments), segments, text);
      }
      return;
    }
    if (depth >= maxDepth) {
      try {
        const text = JSON.stringify(node);
        if (text && text.toLowerCase().includes(needleLower)) {
          found++;
          onMatch(formatSegments(segments), segments, text);
        }
      } catch {
        // Ignore unserializable objects.
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && found < maxMatches; i++) {
        walk(node[i], [...segments, `[${i}]`], depth + 1);
      }
      return;
    }
    for (const [key, child] of Object.entries(
      node as Record<string, unknown>,
    )) {
      if (found >= maxMatches) {
        break;
      }
      const nextSegments = [...segments, key];
      if (key.toLowerCase().includes(needleLower)) {
        found++;
        const preview =
          child !== null && typeof child === "object"
            ? `${key}: {…}`
            : `${key}: ${String(child)}`;
        onMatch(formatSegments(nextSegments), nextSegments, preview);
      }
      walk(child, nextSegments, depth + 1);
    }
  };

  walk(value, [], 0);
}

function formatSegments(segments: string[]): string {
  let out = "";
  for (const seg of segments) {
    out = out ? (seg.startsWith("[") ? `${out}${seg}` : `${out}.${seg}`) : seg;
  }
  return out;
}

function failureTexts(failure: TemporalFailureInfo | undefined): string[] {
  const out: string[] = [];
  let cur: TemporalFailureInfo | undefined = failure;
  let guard = 0;
  while (cur && guard++ < 10) {
    if (cur.type) out.push(cur.type);
    if (cur.message) out.push(cur.message);
    if (cur.stackTrace) out.push(cur.stackTrace);
    cur = cur.cause;
  }
  return out;
}

const MAX_TOTAL_MATCHES = 250;

/**
 * Pure in-memory search across a run's decoded Workflow Input, Result, Memo,
 * Grouped Spans (labels, summaries, inputs, outputs, errors), and Raw Events.
 * Runs with zero network calls and computes exact ancestor paths for JSON
 * auto-unfolding in `TemporalPayloadView`.
 */
export function searchExecutionHistory(
  detail: TemporalExecutionDetail,
  query: string,
): HistorySearchResult {
  const trimmed = query.trim();
  const matchingSpanIds = new Set<string>();
  const matchingEventIds = new Set<number>();
  const pathsByTarget = new Map<string, Set<string>>();
  const matches: HistorySearchMatch[] = [];

  if (!trimmed) {
    return { matches, matchingEventIds, matchingSpanIds, pathsByTarget };
  }

  const needleLower = trimmed.toLowerCase();
  const pushMatch = (match: Omit<HistorySearchMatch, "id">) => {
    if (matches.length >= MAX_TOTAL_MATCHES) {
      return;
    }
    matches.push({ ...match, id: `m-${matches.length}` });
  };

  // 1. Workflow-level fields: input, result, memo, failure
  if (detail.input !== undefined) {
    searchValueTree({
      maxMatches: 25,
      needleLower,
      onMatch: (jsonPath, segments, text) => {
        recordAncestors(pathsByTarget, "workflow:input", segments);
        pushMatch({
          field: jsonPath ? `input.${jsonPath}` : "input",
          jsonPath,
          preview: snippetAround(text, needleLower),
          scope: "workflow",
        });
      },
      value: detail.input,
    });
  }
  if (detail.result !== undefined) {
    searchValueTree({
      maxMatches: 25,
      needleLower,
      onMatch: (jsonPath, segments, text) => {
        recordAncestors(pathsByTarget, "workflow:result", segments);
        pushMatch({
          field: jsonPath ? `result.${jsonPath}` : "result",
          jsonPath,
          preview: snippetAround(text, needleLower),
          scope: "workflow",
        });
      },
      value: detail.result,
    });
  }
  if (Object.keys(detail.execution.memo ?? {}).length > 0) {
    searchValueTree({
      maxMatches: 25,
      needleLower,
      onMatch: (jsonPath, segments, text) => {
        recordAncestors(pathsByTarget, "workflow:memo", segments);
        pushMatch({
          field: jsonPath ? `memo.${jsonPath}` : "memo",
          jsonPath,
          preview: snippetAround(text, needleLower),
          scope: "workflow",
        });
      },
      value: detail.execution.memo,
    });
  }
  for (const text of failureTexts(detail.failure)) {
    if (text.toLowerCase().includes(needleLower)) {
      pushMatch({
        field: "workflow.failure",
        preview: snippetAround(text, needleLower),
        scope: "workflow",
      });
      break;
    }
  }

  // 2. Spans: label, userSummary, summary, taskQueue, input, output, error
  const checkSpan = (span: TemporalGroupedSpan) => {
    const headerFields: Array<[string, string | undefined]> = [
      ["label", span.label],
      ["summary", span.userSummary],
      ["detail", span.summary],
      ["taskQueue", span.taskQueue],
      ["activityId", span.activityId],
      ["childWorkflowId", span.childWorkflowId],
    ];
    for (const [field, val] of headerFields) {
      if (val && val.toLowerCase().includes(needleLower)) {
        matchingSpanIds.add(span.id);
        for (const eid of span.eventIds) matchingEventIds.add(eid);
        pushMatch({
          eventId: span.startedEventId,
          field: `${span.label} (${field})`,
          preview: snippetAround(val, needleLower),
          scope: "span",
          spanId: span.id,
        });
      }
    }

    if (span.input !== undefined) {
      searchValueTree({
        maxMatches: 15,
        needleLower,
        onMatch: (jsonPath, segments, text) => {
          matchingSpanIds.add(span.id);
          for (const eid of span.eventIds) matchingEventIds.add(eid);
          recordAncestors(pathsByTarget, `span:${span.id}:input`, segments);
          pushMatch({
            eventId: span.startedEventId,
            field: `${span.label} input${jsonPath ? `.${jsonPath}` : ""}`,
            jsonPath,
            preview: snippetAround(text, needleLower),
            scope: "span",
            spanId: span.id,
          });
        },
        value: span.input,
      });
    }

    if (span.output !== undefined) {
      searchValueTree({
        maxMatches: 15,
        needleLower,
        onMatch: (jsonPath, segments, text) => {
          matchingSpanIds.add(span.id);
          for (const eid of span.eventIds) matchingEventIds.add(eid);
          recordAncestors(pathsByTarget, `span:${span.id}:output`, segments);
          pushMatch({
            eventId: span.closedEventId ?? span.startedEventId,
            field: `${span.label} output${jsonPath ? `.${jsonPath}` : ""}`,
            jsonPath,
            preview: snippetAround(text, needleLower),
            scope: "span",
            spanId: span.id,
          });
        },
        value: span.output,
      });
    }

    for (const text of failureTexts(span.error)) {
      if (text.toLowerCase().includes(needleLower)) {
        matchingSpanIds.add(span.id);
        for (const eid of span.eventIds) matchingEventIds.add(eid);
        pushMatch({
          eventId: span.closedEventId ?? span.startedEventId,
          field: `${span.label} error`,
          preview: snippetAround(text, needleLower),
          scope: "span",
          spanId: span.id,
        });
        break;
      }
    }
  };

  for (const span of detail.spans) {
    if (matches.length >= MAX_TOTAL_MATCHES) break;
    checkSpan(span);
  }

  // 3. Raw events (eventType, eventId, and attributes not already matched via a span)
  const checkRawEvent = (evt: TemporalHistoryEvent) => {
    const idMatch = String(evt.eventId) === trimmed;
    const typeMatch = evt.eventType.toLowerCase().includes(needleLower);
    if (idMatch || typeMatch) {
      matchingEventIds.add(evt.eventId);
      pushMatch({
        eventId: evt.eventId,
        field: `#${evt.eventId} ${evt.eventType}`,
        preview: evt.eventType,
        scope: "raw-event",
      });
      return;
    }
    searchValueTree({
      maxDepth: 6,
      maxMatches: 3,
      needleLower,
      onMatch: (jsonPath, segments, text) => {
        matchingEventIds.add(evt.eventId);
        recordAncestors(pathsByTarget, `event:${evt.eventId}`, segments);
        pushMatch({
          eventId: evt.eventId,
          field: `#${evt.eventId} ${evt.eventType}${jsonPath ? `.${jsonPath}` : ""}`,
          jsonPath,
          preview: snippetAround(text, needleLower),
          scope: "raw-event",
        });
      },
      value: evt.attributes,
    });
  };

  for (const evt of detail.rawEvents) {
    if (matches.length >= MAX_TOTAL_MATCHES) break;
    checkRawEvent(evt);
  }

  return { matches, matchingEventIds, matchingSpanIds, pathsByTarget };
}
