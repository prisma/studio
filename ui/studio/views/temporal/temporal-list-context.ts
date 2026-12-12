import { useSyncExternalStore } from "react";

/**
 * The list a workflow was opened from: its name and its rows as they were when
 * the row was opened. It lives in memory only, so a shared link or a
 * reload shows the workflow without it. A row that changes state afterwards
 * stays in its place, so "next" means the row the user saw next.
 */
export interface TemporalListContext {
  items: Array<{ runId?: string; workflowId: string }>;
  label: string;
  namespace?: string;
}

interface ScopedListContext {
  /** Location key of the workflow currently bound to this list navigation, once landed. */
  activeKey: string | null;
  context: TemporalListContext;
  /** True immediately after setTemporalListContext until the originating hash navigation lands. */
  pendingNavigation: boolean;
}

let scoped: ScopedListContext | null = null;
const listeners = new Set<() => void>();
let navigationListenersAttached = false;

function emitChange() {
  listeners.forEach((listener) => listener());
}

function readHashParams(): URLSearchParams | null {
  if (typeof window === "undefined") {
    return null;
  }

  return new URLSearchParams(window.location.hash.slice(1));
}

function locationKey(
  namespace: string,
  workflowId: string,
  runId: string | undefined,
): string {
  return `${namespace}\0${workflowId}\0${runId ?? ""}`;
}

function clearScopedContext() {
  if (scoped !== null) {
    scoped = null;
    emitChange();
  }
}

function handleExternalNavigation() {
  if (!scoped) {
    return;
  }

  const params = readHashParams();
  const wf = params?.get("temporalWf") ?? "";
  const run = params?.get("temporalRun") ?? undefined;
  const ns = params?.get("temporalNs") ?? "default";

  if (scoped.pendingNavigation) {
    if (
      wf &&
      (!scoped.context.namespace || scoped.context.namespace === ns) &&
      temporalListPosition(scoped.context, wf, run, ns) >= 0
    ) {
      scoped = {
        activeKey: locationKey(ns, wf, run),
        context: scoped.context,
        pendingNavigation: false,
      };
      emitChange();
      return;
    }

    clearScopedContext();
    return;
  }

  // Any subsequent hash/history navigation leaves the originating list session.
  clearScopedContext();
}

function ensureNavigationListeners() {
  if (navigationListenersAttached || typeof window === "undefined") {
    return;
  }

  navigationListenersAttached = true;
  window.addEventListener("hashchange", handleExternalNavigation);
  window.addEventListener("popstate", handleExternalNavigation);
}

export function setTemporalListContext(context: TemporalListContext | null) {
  if (!context) {
    clearScopedContext();
    return;
  }

  ensureNavigationListeners();
  const hashNs = readHashParams()?.get("temporalNs") ?? undefined;
  const namespace = context.namespace ?? hashNs;

  scoped = {
    activeKey: null,
    context: namespace ? { ...context, namespace } : context,
    pendingNavigation: true,
  };
  emitChange();
}

/**
 * Records an in-list neighbour step (j/k or Previous/Next arrows) so the list
 * snapshot stays bound to the newly opened item without being invalidated.
 */
export function markTemporalListStep(
  namespace: string,
  workflowId: string,
  runId: string | undefined,
) {
  if (!scoped) {
    return;
  }

  scoped = {
    activeKey: locationKey(namespace, workflowId, runId),
    context: scoped.context,
    pendingNavigation: false,
  };
  emitChange();
}

function getScopedSnapshot(): ScopedListContext | null {
  return scoped;
}

export function useTemporalListContext(target?: {
  namespace: string;
  runId?: string;
  workflowId: string;
}): TemporalListContext | null {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    getScopedSnapshot,
    () => null,
  );

  if (!snapshot) {
    return null;
  }

  if (!target) {
    return snapshot.context;
  }

  if (
    snapshot.context.namespace &&
    snapshot.context.namespace !== target.namespace
  ) {
    return null;
  }

  if (
    snapshot.activeKey !== null &&
    snapshot.activeKey !==
      locationKey(target.namespace, target.workflowId, target.runId)
  ) {
    return null;
  }

  return snapshot.context;
}

/** Where a workflow is in the list: its run when the list has it, otherwise its Workflow ID. */
export function temporalListPosition(
  context: TemporalListContext,
  workflowId: string,
  runId: string | undefined,
  namespace?: string,
): number {
  if (
    namespace !== undefined &&
    context.namespace !== undefined &&
    context.namespace !== namespace
  ) {
    return -1;
  }

  const exact = context.items.findIndex(
    (item) => item.workflowId === workflowId && item.runId === runId,
  );

  return exact >= 0
    ? exact
    : context.items.findIndex((item) => item.workflowId === workflowId);
}
