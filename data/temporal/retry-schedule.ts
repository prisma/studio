import type { TemporalActivityPolicy } from "./types";

export interface ProjectedRetryAttempt {
  atMs: number;
  attempt: number;
  intervalMs: number;
  /** True when the attempt time is conditional on the running attempt failing. */
  isEstimated?: boolean;
  isFinal?: boolean;
}

export interface ActivityTimeoutBudget {
  elapsedMs: number;
  label: string;
  leftMs: number;
  share: number;
  totalMs: number;
}

export interface ActivityRetryProjection {
  budgets: ActivityTimeoutBudget[];
  deadlineMs?: number;
  givesUpAtMs?: number;
  givesUpReason:
    | "cancel-requested"
    | "max-attempts"
    | "schedule-to-close"
    | "unknown"
    | "unlimited";
  nextAttemptInMs?: number;
  /**
   * Remaining attempts not yet started, including the current attempt when
   * `state === "Scheduled"` and excluding it when already started.
   */
  remainingAttempts: number | null;
  upcoming: ProjectedRetryAttempt[];
}

const DEFAULT_INITIAL_INTERVAL_MS = 1_000;
const DEFAULT_BACKOFF_COEFFICIENT = 2;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function maxBackoffIntervalMs(
  policy: TemporalActivityPolicy | undefined,
): number {
  const initial = Math.max(
    1,
    policy?.initialIntervalMs ?? DEFAULT_INITIAL_INTERVAL_MS,
  );
  const coeff = Math.max(
    1,
    policy?.backoffCoefficient ?? DEFAULT_BACKOFF_COEFFICIENT,
  );
  const maxInterval =
    policy?.maximumIntervalMs && policy.maximumIntervalMs > 0
      ? policy.maximumIntervalMs
      : initial * 100;

  return coeff === 1 ? Math.min(initial, maxInterval) : maxInterval;
}

function backoffIntervalMs(
  attempt: number,
  policy: TemporalActivityPolicy | undefined,
): number {
  const initial = Math.max(
    1,
    policy?.initialIntervalMs ?? DEFAULT_INITIAL_INTERVAL_MS,
  );
  const coeff = Math.max(
    1,
    policy?.backoffCoefficient ?? DEFAULT_BACKOFF_COEFFICIENT,
  );
  const maxInterval = maxBackoffIntervalMs(policy);
  // Backoff before attempt `k` (k >= 2) uses exponent `k - 2`.
  const exponent = Math.max(0, attempt - 2);
  return Math.min(maxInterval, Math.round(initial * coeff ** exponent));
}

/**
 * Projects an open or retrying Activity's upcoming retry schedule and active
 * timeout budgets using Temporal's exponential backoff rules.
 *
 * `maxUpcoming` limits only the preview entries in `upcoming`; `nextAttemptInMs`
 * is still computed from the first admitted scheduled attempt.
 */
export function projectActivityRetrySchedule(args: {
  attempt: number;
  expirationTimeIso?: string;
  lastHeartbeatIso?: string;
  lastStartedIso?: string;
  /**
   * Live pending record maximum attempts (`0` means unlimited). When omitted,
   * falls back to `policy.maximumAttempts`.
   */
  maximumAttempts?: number;
  nextAttemptIso?: string;
  nowMs: number;
  paused?: boolean;
  /**
   * Pending Activity's `scheduledTime` from `DescribeWorkflowExecution`, used
   * as fallback next-attempt time for a `Scheduled` retry when
   * `nextAttemptIso` is absent, separate from the original `scheduledTimeIso`
   * used for Schedule-to-Close timeout budgets.
   */
  pendingScheduledTimeIso?: string;
  policy?: TemporalActivityPolicy;
  scheduledTimeIso?: string;
  state: "CancelRequested" | "Scheduled" | "Started" | "Unspecified";
  maxUpcoming?: number;
}): ActivityRetryProjection {
  const {
    attempt,
    expirationTimeIso,
    lastHeartbeatIso,
    lastStartedIso,
    maximumAttempts,
    maxUpcoming = 5,
    nextAttemptIso,
    nowMs,
    paused,
    pendingScheduledTimeIso,
    policy,
    scheduledTimeIso,
    state,
  } = args;

  const effectiveMaxAttempts =
    maximumAttempts !== undefined
      ? Math.max(0, maximumAttempts)
      : Math.max(0, policy?.maximumAttempts ?? 0);
  const scheduledMs = scheduledTimeIso ? Date.parse(scheduledTimeIso) : NaN;
  const expirationMs = expirationTimeIso ? Date.parse(expirationTimeIso) : NaN;
  const deadlineMs = Number.isFinite(expirationMs)
    ? expirationMs
    : Number.isFinite(scheduledMs) &&
        policy?.scheduleToCloseTimeoutMs &&
        policy.scheduleToCloseTimeoutMs > 0
      ? scheduledMs + policy.scheduleToCloseTimeoutMs
      : undefined;

  const budgets: ActivityTimeoutBudget[] = [];

  if (deadlineMs !== undefined && Number.isFinite(scheduledMs)) {
    const totalMs = Math.max(1, deadlineMs - scheduledMs);
    const elapsedMs = Math.max(0, nowMs - scheduledMs);
    const leftMs = Math.max(0, deadlineMs - nowMs);
    budgets.push({
      elapsedMs,
      label: "Schedule-to-Close",
      leftMs,
      share: clamp01(elapsedMs / totalMs),
      totalMs,
    });
  }

  const isAttemptRunning = state === "Started" || state === "CancelRequested";
  const startedMs = lastStartedIso ? Date.parse(lastStartedIso) : NaN;

  if (
    policy?.startToCloseTimeoutMs &&
    policy.startToCloseTimeoutMs > 0 &&
    isAttemptRunning &&
    Number.isFinite(startedMs)
  ) {
    const totalMs = policy.startToCloseTimeoutMs;
    const elapsedMs = Math.max(0, nowMs - startedMs);
    budgets.push({
      elapsedMs,
      label: "Start-to-Close",
      leftMs: Math.max(0, totalMs - elapsedMs),
      share: clamp01(elapsedMs / totalMs),
      totalMs,
    });
  }

  if (
    policy?.heartbeatTimeoutMs &&
    policy.heartbeatTimeoutMs > 0 &&
    isAttemptRunning
  ) {
    const heartbeatMs = lastHeartbeatIso ? Date.parse(lastHeartbeatIso) : NaN;
    // Ignore heartbeats recorded on an earlier attempt before this attempt started.
    const refMs =
      Number.isFinite(startedMs) && Number.isFinite(heartbeatMs)
        ? Math.max(startedMs, heartbeatMs)
        : Number.isFinite(heartbeatMs)
          ? heartbeatMs
          : startedMs;
    if (Number.isFinite(refMs)) {
      const totalMs = policy.heartbeatTimeoutMs;
      const elapsedMs = Math.max(0, nowMs - refMs);
      budgets.push({
        elapsedMs,
        label: "Heartbeat",
        leftMs: Math.max(0, totalMs - elapsedMs),
        share: clamp01(elapsedMs / totalMs),
        totalMs,
      });
    }
  }

  if (state === "CancelRequested") {
    return {
      budgets,
      deadlineMs,
      givesUpReason: "cancel-requested",
      remainingAttempts: 0,
      upcoming: [],
    };
  }

  const firstNextAttempt = state === "Scheduled" ? attempt : attempt + 1;
  const remainingByCap =
    effectiveMaxAttempts > 0
      ? Math.max(0, effectiveMaxAttempts - firstNextAttempt + 1)
      : null;

  if (paused) {
    return {
      budgets,
      deadlineMs,
      givesUpAtMs: effectiveMaxAttempts > 0 ? undefined : deadlineMs,
      givesUpReason:
        effectiveMaxAttempts > 0
          ? "max-attempts"
          : deadlineMs !== undefined
            ? "schedule-to-close"
            : "unlimited",
      remainingAttempts: remainingByCap,
      upcoming: [],
    };
  }

  const explicitNextMs = nextAttemptIso ? Date.parse(nextAttemptIso) : NaN;
  const fallbackNextMs =
    state === "Scheduled" && pendingScheduledTimeIso
      ? Date.parse(pendingScheduledTimeIso)
      : NaN;
  const scheduledNextMs = Number.isFinite(explicitNextMs)
    ? explicitNextMs
    : fallbackNextMs;
  const hasExplicitFutureNext =
    Number.isFinite(scheduledNextMs) && scheduledNextMs > nowMs;
  const hasAuthoritativeNext =
    state === "Scheduled" ||
    (Number.isFinite(explicitNextMs) && explicitNextMs >= nowMs);

  const upcoming: ProjectedRetryAttempt[] = [];
  let cursorAttempt = firstNextAttempt;
  let cursorMs =
    state === "Scheduled"
      ? hasExplicitFutureNext
        ? scheduledNextMs
        : nowMs
      : hasAuthoritativeNext
        ? explicitNextMs
        : nowMs + backoffIntervalMs(cursorAttempt, policy);

  // Walk future retries (up to a safe bound) to compute both the upcoming
  // preview list and the final give-up policy.
  const maxWalk = 500;
  let walked = 0;
  let lastValidAttempt = attempt;
  let firstAdmittedAtMs: number | undefined;

  while (walked < maxWalk) {
    if (effectiveMaxAttempts > 0 && cursorAttempt > effectiveMaxAttempts) {
      break;
    }
    if (deadlineMs !== undefined && cursorMs > deadlineMs) {
      break;
    }

    if (firstAdmittedAtMs === undefined) {
      firstAdmittedAtMs = cursorMs;
    }

    const isAuthoritativeEntry = walked === 0 && hasAuthoritativeNext;
    const intervalMs = isAuthoritativeEntry
      ? Math.max(0, cursorMs - nowMs)
      : backoffIntervalMs(cursorAttempt, policy);

    if (upcoming.length < maxUpcoming) {
      upcoming.push({
        atMs: cursorMs,
        attempt: cursorAttempt,
        intervalMs,
        ...(isAuthoritativeEntry ? {} : { isEstimated: true }),
      });
    }

    lastValidAttempt = cursorAttempt;
    cursorAttempt += 1;
    cursorMs += backoffIntervalMs(cursorAttempt, policy);
    walked += 1;
  }

  const cappedByAttempts =
    effectiveMaxAttempts > 0 && cursorAttempt > effectiveMaxAttempts;
  const cappedByDeadline = deadlineMs !== undefined && cursorMs > deadlineMs;

  if (
    upcoming.length > 0 &&
    upcoming[upcoming.length - 1]!.attempt === lastValidAttempt &&
    (cappedByAttempts || cappedByDeadline)
  ) {
    upcoming[upcoming.length - 1]!.isFinal = true;
  }

  const nextAttemptInMs =
    hasAuthoritativeNext && firstAdmittedAtMs !== undefined
      ? Math.max(0, firstAdmittedAtMs - nowMs)
      : undefined;

  if (cappedByDeadline && !cappedByAttempts) {
    return {
      budgets,
      deadlineMs,
      givesUpAtMs: deadlineMs,
      givesUpReason: "schedule-to-close",
      nextAttemptInMs,
      remainingAttempts: walked,
      upcoming,
    };
  }

  if (cappedByAttempts) {
    return {
      budgets,
      deadlineMs,
      givesUpReason: "max-attempts",
      nextAttemptInMs,
      remainingAttempts: remainingByCap,
      upcoming,
    };
  }

  // The bounded walk stopped at `maxWalk` before hitting a cap. Derive the
  // limiting policy analytically without misclassifying finite limits.
  if (effectiveMaxAttempts > 0 && deadlineMs === undefined) {
    return {
      budgets,
      deadlineMs,
      givesUpReason: "max-attempts",
      nextAttemptInMs,
      remainingAttempts: remainingByCap,
      upcoming,
    };
  }

  const isConstantBackoff =
    Math.max(1, policy?.backoffCoefficient ?? DEFAULT_BACKOFF_COEFFICIENT) ===
    1;

  if (effectiveMaxAttempts === 0 && deadlineMs !== undefined) {
    const nextStep = backoffIntervalMs(cursorAttempt + 1, policy);
    const maxStep = isConstantBackoff ? nextStep : maxBackoffIntervalMs(policy);
    const remaining =
      nextStep > 0 && nextStep === maxStep && cursorMs <= deadlineMs
        ? walked + Math.floor((deadlineMs - cursorMs) / nextStep) + 1
        : null;
    return {
      budgets,
      deadlineMs,
      givesUpAtMs: deadlineMs,
      givesUpReason: "schedule-to-close",
      nextAttemptInMs,
      remainingAttempts: remaining,
      upcoming,
    };
  }

  if (effectiveMaxAttempts > 0 && deadlineMs !== undefined) {
    const remainingAfterCursor = Math.max(
      0,
      effectiveMaxAttempts - cursorAttempt,
    );
    const nextStep = backoffIntervalMs(cursorAttempt + 1, policy);
    const maxStep = isConstantBackoff ? nextStep : maxBackoffIntervalMs(policy);
    const minFinalAtMs = cursorMs + remainingAfterCursor * nextStep;
    const maxFinalAtMs = cursorMs + remainingAfterCursor * maxStep;

    if (maxFinalAtMs <= deadlineMs) {
      return {
        budgets,
        deadlineMs,
        givesUpReason: "max-attempts",
        nextAttemptInMs,
        remainingAttempts: remainingByCap,
        upcoming,
      };
    }

    if (minFinalAtMs > deadlineMs) {
      const remaining =
        nextStep > 0 && nextStep === maxStep && cursorMs <= deadlineMs
          ? walked + Math.floor((deadlineMs - cursorMs) / nextStep) + 1
          : null;
      return {
        budgets,
        deadlineMs,
        givesUpAtMs: deadlineMs,
        givesUpReason: "schedule-to-close",
        nextAttemptInMs,
        remainingAttempts: remaining,
        upcoming,
      };
    }

    return {
      budgets,
      deadlineMs,
      givesUpReason: "unknown",
      nextAttemptInMs,
      remainingAttempts: null,
      upcoming,
    };
  }

  return {
    budgets,
    deadlineMs,
    givesUpReason: "unlimited",
    nextAttemptInMs,
    remainingAttempts: null,
    upcoming,
  };
}
