import { MAX_SUMMARIES_PER_STEP, summaryOf, timerLabel } from "./type-map";
import type {
  TemporalGroupedSpan,
  TemporalSpanKind,
  TemporalSpanStatus,
} from "./types";

/**
 * The spans of a run that are one business step: the same Activity or Child
 * Workflow with the same summary, the same Signal or Update, or Timers with
 * the same summary or length.
 */
export interface TemporalRunStep {
  /** The durations of all its spans added up. */
  durationMs: number;
  /** The Activity or Child Workflow Type, when the step is named by its summary. */
  implementation?: string;
  key: string;
  kind: TemporalSpanKind;
  label: string;
  /** The most attempts any of its spans took. */
  maxAttempt: number;
  spans: TemporalGroupedSpan[];
  /** The status among its spans that most needs a look. */
  status: TemporalSpanStatus;
}

export interface TemporalRunSteps {
  /** How many steps the limit left out. */
  hiddenCount: number;
  steps: TemporalRunStep[];
}

/** The most urgent status first. */
const STATUS_URGENCY: TemporalSpanStatus[] = [
  "failed",
  "timed-out",
  "retrying",
  "running",
  "canceled",
  "terminated",
  "unknown",
  "completed",
  "fired",
];

function statusUrgency(status: TemporalSpanStatus): number {
  return STATUS_URGENCY.indexOf(status);
}

/**
 * Groups a run's spans into steps for a short overview, named as the Workflow
 * Type's diagram names them: an Activity or Child Workflow by the summary the
 * code gave it, a Timer by its summary or its length, in the order each first
 * started. A loop that runs an Activity 20 times is then one step, not 20 rows.
 * A type with more than `MAX_SUMMARIES_PER_STEP` summaries in the run is one
 * step named by its type, because its summaries name single calls.
 *
 * With more steps than `limit`, the most urgent steps stay (in `STATUS_URGENCY`
 * order) and the remaining places go to the earliest other steps, restored to
 * chronological order for display.
 */
export function summarizeRunSteps(
  spans: TemporalGroupedSpan[],
  limit: number,
): TemporalRunSteps {
  const byKey = new Map<
    string,
    { firstStartOffsetMs: number; step: TemporalRunStep }
  >();
  const stepSpans = spans.filter(
    (span) => span.kind !== "workflow" && span.kind !== "workflow-task",
  );
  const summariesByType = new Map<string, Set<string>>();

  for (const span of stepSpans) {
    const summary = summaryOf(span);

    if (
      summary &&
      (span.kind === "activity" || span.kind === "child-workflow")
    ) {
      const type = JSON.stringify([span.kind, span.label]);
      const summaries = summariesByType.get(type) ?? new Set<string>();

      summaries.add(summary);
      summariesByType.set(type, summaries);
    }
  }

  for (const span of stepSpans) {
    const type = JSON.stringify([span.kind, span.label]);
    const summary = summaryOf(span);
    const named =
      summary !== undefined &&
      (span.kind === "activity" || span.kind === "child-workflow") &&
      (summariesByType.get(type)?.size ?? 0) <= MAX_SUMMARIES_PER_STEP;
    // A Timer's own label is a sequence number, so Timers go by summary or exact duration.
    const { key, label } =
      span.kind === "timer"
        ? {
            key:
              summary !== undefined
                ? JSON.stringify(["timer", "summary", summary])
                : span.timerMs !== undefined
                  ? JSON.stringify(["timer", "duration", span.timerMs])
                  : JSON.stringify(["timer", "unnamed"]),
            label: timerLabel(span),
          }
        : named
          ? {
              key: JSON.stringify([span.kind, span.label, summary]),
              label: summary,
            }
          : { key: type, label: span.label };
    const existing = byKey.get(key);

    if (!existing) {
      byKey.set(key, {
        firstStartOffsetMs: span.startOffsetMs,
        step: {
          durationMs: span.durationMs,
          ...(named && span.kind !== "timer"
            ? {
                implementation:
                  span.kind === "child-workflow"
                    ? span.label.replace(/^Child: /, "")
                    : span.label,
              }
            : {}),
          key,
          kind: span.kind,
          label,
          maxAttempt: span.attempt ?? 1,
          spans: [span],
          status: span.status,
        },
      });
      continue;
    }

    const { step } = existing;

    existing.firstStartOffsetMs = Math.min(
      existing.firstStartOffsetMs,
      span.startOffsetMs,
    );
    step.spans.push(span);
    step.durationMs += span.durationMs;
    step.maxAttempt = Math.max(step.maxAttempt, span.attempt ?? 1);

    if (statusUrgency(span.status) < statusUrgency(step.status)) {
      step.status = span.status;
    }
  }

  const all = [...byKey.values()]
    .sort((a, b) => a.firstStartOffsetMs - b.firstStartOffsetMs)
    .map((entry) => entry.step);
  const maxSteps = Math.max(0, limit);

  if (all.length <= maxSteps) {
    return { hiddenCount: 0, steps: all };
  }

  const kept = new Set(
    [...all]
      .sort((a, b) => statusUrgency(a.status) - statusUrgency(b.status))
      .slice(0, maxSteps),
  );

  return {
    hiddenCount: all.length - kept.size,
    steps: all.filter((step) => kept.has(step)),
  };
}
