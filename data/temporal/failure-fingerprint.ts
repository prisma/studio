import { failureOrigin, rootCauseOf, shortenPath } from "./failure";
import type {
  TemporalAttentionItem,
  TemporalAttentionKind,
  TemporalFailureInfo,
} from "./types";

export interface FailureFingerprint {
  key: string;
  label: string;
  originFrame?: string;
}

export interface TemporalAttentionCluster {
  activityType?: string;
  /** Distinct workflow runs affected by this fingerprint cluster. */
  count: number;
  earliestTime: string;
  failure?: TemporalFailureInfo;
  fingerprint: string;
  /** Total attention items grouped into this cluster (may exceed `count` when one run has multiple retrying activities). */
  itemCount: number;
  items: TemporalAttentionItem[];
  kind: TemporalAttentionKind;
  label: string;
  latestTime: string;
  originFrame?: string;
  sampleItem: TemporalAttentionItem;
  workflowType: string;
}

/**
 * Normalizes volatile runtime tokens (UUIDs, ISO timestamps, IP:port pairs,
 * long hex hashes, and multi-digit IDs) so identical bugs across many runs
 * cluster under one stable fingerprint.
 */
export function normalizeFailureMessage(message: string): string {
  return message
    .trim()
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      "<uuid>",
    )
    .replace(
      /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g,
      "<ts>",
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "<addr>")
    .replace(/\b0x[0-9a-f]{6,}\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>")
    .replace(/\b\d{3,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .slice(0, 180);
}

export function fingerprintFailure(args: {
  activityType?: string;
  detail?: string;
  failure?: TemporalFailureInfo;
  kind: TemporalAttentionKind;
  workflowType: string;
}): FailureFingerprint {
  const root = args.failure ? rootCauseOf(args.failure) : undefined;
  const origin = args.failure ? failureOrigin(args.failure) : null;
  const originFrame =
    origin?.file && origin.line
      ? `${shortenPath(origin.file, 2)}:${origin.line}${origin.functionName ? ` (${origin.functionName})` : ""}`
      : origin?.file
        ? shortenPath(origin.file, 2)
        : undefined;

  const errorType = root?.type?.trim() || args.failure?.type?.trim() || "";
  const rawMessage =
    root?.message?.trim() ||
    args.failure?.message?.trim() ||
    args.detail?.trim() ||
    args.kind;
  const normalized = normalizeFailureMessage(rawMessage);
  const stepPart = args.activityType ? `:${args.activityType}` : "";
  const locationPart = originFrame ?? normalized;

  const key = `${args.kind}|${args.workflowType}${stepPart}|${errorType}|${locationPart}`;
  const label = errorType
    ? normalized.startsWith(errorType)
      ? normalized
      : `${errorType}: ${normalized}`
    : normalized;

  return {
    key,
    label,
    ...(originFrame ? { originFrame } : {}),
  };
}

/**
 * Groups flat Needs Attention items into stable error-fingerprint clusters,
 * sorted by severity priority and affected run count descending.
 */
export function clusterAttentionItems(
  items: readonly TemporalAttentionItem[],
): TemporalAttentionCluster[] {
  const byKey = new Map<
    string,
    { cluster: TemporalAttentionCluster; runIds: Set<string> }
  >();

  for (const item of items) {
    const computed =
      item.fingerprint && item.fingerprintLabel
        ? {
            key: item.fingerprint,
            label: item.fingerprintLabel,
            originFrame: item.originFrame,
          }
        : fingerprintFailure({
            activityType: item.activityType,
            detail: item.detail,
            failure: item.failure,
            kind: item.kind,
            workflowType: item.workflowType,
          });

    const itemTime = item.since ?? item.startTime;
    const runKey = item.runId || item.workflowId;
    const entry = byKey.get(computed.key);
    if (!entry) {
      const runIds = new Set<string>([runKey]);
      byKey.set(computed.key, {
        cluster: {
          ...(item.activityType ? { activityType: item.activityType } : {}),
          count: runIds.size,
          earliestTime: itemTime,
          ...(item.failure ? { failure: item.failure } : {}),
          fingerprint: computed.key,
          itemCount: 1,
          items: [item],
          kind: item.kind,
          label: computed.label,
          latestTime: itemTime,
          ...(computed.originFrame
            ? { originFrame: computed.originFrame }
            : {}),
          sampleItem: item,
          workflowType: item.workflowType,
        },
        runIds,
      });
      continue;
    }

    const { cluster: existing, runIds } = entry;
    existing.items.push(item);
    existing.itemCount = existing.items.length;
    runIds.add(runKey);
    existing.count = runIds.size;
    if (Date.parse(itemTime) < Date.parse(existing.earliestTime)) {
      existing.earliestTime = itemTime;
    }
    if (Date.parse(itemTime) > Date.parse(existing.latestTime)) {
      existing.latestTime = itemTime;
      existing.sampleItem = item;
    }
    if (!existing.failure && item.failure) {
      existing.failure = item.failure;
    }
  }

  const kindOrder: Record<TemporalAttentionKind, number> = {
    "no-worker": 0,
    "workflow-task-failing": 1,
    "activity-retrying": 2,
    failed: 3,
    "long-running": 4,
  };

  return Array.from(byKey.values(), ({ cluster }) => cluster).sort((a, b) => {
    if (a.count !== b.count) {
      return b.count - a.count;
    }
    const ko = kindOrder[a.kind] - kindOrder[b.kind];
    if (ko !== 0) {
      return ko;
    }
    return Date.parse(b.latestTime) - Date.parse(a.latestTime);
  });
}
