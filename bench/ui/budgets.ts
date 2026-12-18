/**
 * UI performance budgets. A metric over its budget's limit (`max`) is flagged
 * in the summary and in the results file (`details.budget.over`).
 *
 * Interaction and row budgets have two tiers, as Studio's performance goals
 * do: a floor, which is their limit, and a target. They also report which
 * tier the metric reached (`details.budget.tier`).
 *
 * Flags never fail the run: the benchmark reports them. The CI job
 * (`.github/workflows/bench.yml`) shows them in its log, not in its job
 * summary.
 */
import type { BenchMetric } from "../core/format";

/**
 * The goals ask that every click, key press and scroll step paint its result
 * within 200 ms: the "good" Interaction to Next Paint threshold
 * (https://web.dev/articles/inp), which the goals apply to scroll steps too,
 * though INP itself doesn't measure scrolling. The budget judges the p95 of
 * the measured inputs.
 */
export const INTERACTION_FLOOR_MS = 200;

/**
 * The goals' target: cell clicks, arrow keys and typing paint their result
 * within about 50 ms. That is also the time the RAIL model gives a page to
 * handle an input (https://web.dev/articles/rail), though RAIL's own goal for
 * showing the response is 100 ms. Scroll steps share the target. The goals'
 * 60 fps for scrolling, about 17 ms a frame, is stricter, and no budget
 * checks it yet.
 */
export const INTERACTION_TARGET_MS = 50;

/**
 * The goals: opening a table or turning a page never takes more than 1 s to
 * show rows. The budget judges the median, so this is checked on a typical
 * run, not on the slowest.
 */
export const ROWS_FLOOR_MS = 1000;

/** Opening a table or turning a page shows rows within a few hundred ms. */
export const ROWS_TARGET_MS = 300;

/**
 * Where a metric stands against a budget with a target:
 * - `meets-target`: at or under the target;
 * - `over-target`: over the target, and at or under the floor;
 * - `below-floor`: over the floor, the only tier that is over budget.
 * In an `exclusive` budget, "at or under" becomes "under", and "over"
 * becomes "at or over".
 */
export type BudgetTier = "below-floor" | "meets-target" | "over-target";

export interface Budget {
  /** Metric ids the budget applies to. */
  ids: RegExp;
  statistic: "max" | "median" | "p95";
  /** The limit. In a budget with a `target`, this is the floor. */
  max: number;
  /** At or under this (under it, if `exclusive`), the metric meets the target. Below `max`. */
  target?: number;
  /** The statistic must stay under `max` and `target`, not merely at or under them. */
  exclusive?: boolean;
  reason: string;
}

export interface BudgetResult {
  exclusive?: boolean;
  max: number;
  /** The statistic is over `max`: below the floor, in a budget with a target. */
  over: boolean;
  reason: string;
  statistic: Budget["statistic"];
  target?: number;
  /** Set only in a budget with a target. */
  tier?: BudgetTier;
}

export const UI_BUDGETS: readonly Budget[] = [
  // The longest task in any run, as the acceptance criterion is worded.
  // Chromium reports only tasks over 50 ms, in whole milliseconds, so a
  // 50.4 ms task reads 50: the budget is "under 50 ms", which flags any
  // reported task.
  // Loading scenarios have no long-task budget: evaluating the bundle or
  // laying out 1,500 tables takes a task over 50 ms on every run, so a flag
  // there would say nothing. Their main metric has a budget instead.
  // Long tasks stay a signal of their own, apart from the input tiers: an
  // input's latency ends at the first frame after it, while `max-long-task`
  // covers the whole measured window, work after that frame included.
  {
    exclusive: true,
    ids: /^ui\.(grid|page)\..+\.max-long-task$/,
    max: 50,
    reason:
      "No main-thread task over 50 ms in any run of a grid interaction (Architecture/wide-grid-performance.md acceptance criterion).",
    statistic: "max",
  },
  {
    ids: /^ui\.grid\.(arrow-keys|row-click)\.r\d+$|^ui\.grid\.scroll-[xy]\.r\d+\.step-latency$/,
    max: INTERACTION_FLOOR_MS,
    reason:
      "Paint the result of a click, key press or scroll step within 200 ms at p95 (floor: Interaction to Next Paint's good threshold), and within about 50 ms (target: Studio's goal for clicks, keys and typing).",
    statistic: "p95",
    target: INTERACTION_TARGET_MS,
  },
  {
    ids: /^ui\.type\.[a-z0-9-]+\.[a-z0-9]+(\.open)?$/,
    max: INTERACTION_FLOOR_MS,
    reason:
      "Show each typed key within 200 ms at p95 (floor: Interaction to Next Paint's good threshold), and within about 50 ms (target: Studio's typing target, about 50 ms per keystroke).",
    statistic: "p95",
    target: INTERACTION_TARGET_MS,
  },
  {
    ids: /^ui\.(open\.cold|open\.large-values|page\.next\.r\d+(\.back)?)$/,
    max: ROWS_FLOOR_MS,
    reason:
      "Show rows within a few hundred ms (target: 300 ms) of opening a table or turning a page, and never more than 1 s (floor), on the median.",
    statistic: "median",
    target: ROWS_TARGET_MS,
  },
  {
    ids: /^ui\.schema\.many-tables$/,
    max: 1000,
    reason:
      "Finish a navigation inside 1 s, so the user keeps their flow (RAIL).",
    statistic: "median",
  },
  {
    ids: /^ui\.sidebar\.many-tables$/,
    max: 1000,
    reason: "Show first content within 1 s of opening Studio.",
    statistic: "median",
  },
];

export function findBudget(
  id: string,
  budgets: readonly Budget[] = UI_BUDGETS,
): Budget | undefined {
  return budgets.find((budget) => budget.ids.test(id));
}

/** Adds `details.budget` to every metric a budget applies to. */
export function applyBudgets(
  metrics: readonly BenchMetric[],
  budgets: readonly Budget[] = UI_BUDGETS,
): BenchMetric[] {
  return metrics.map((metric) => {
    const budget = findBudget(metric.id, budgets);

    if (!budget || metric.error) {
      return metric;
    }

    const value = metric[budget.statistic];
    const within = (limit: number) =>
      budget.exclusive ? value < limit : value <= limit;
    const over = !within(budget.max);
    const result: BudgetResult = {
      ...(budget.exclusive ? { exclusive: true } : {}),
      max: budget.max,
      over,
      reason: budget.reason,
      statistic: budget.statistic,
    };

    if (budget.target !== undefined) {
      result.target = budget.target;
      result.tier = over
        ? "below-floor"
        : within(budget.target)
          ? "meets-target"
          : "over-target";
    }

    return { ...metric, details: { ...metric.details, budget: result } };
  });
}

export function getBudgetResult(metric: BenchMetric): BudgetResult | undefined {
  return metric.details?.budget as BudgetResult | undefined;
}
