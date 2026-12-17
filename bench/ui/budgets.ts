/**
 * UI performance budgets. A metric over its budget is flagged in the summary
 * and in the results file (`details.budget`). Flags never fail the run: the
 * benchmark reports them. The CI job (`.github/workflows/bench.yml`) shows
 * them in its log, not in its job summary.
 */
import type { BenchMetric } from "../core/format";

export interface Budget {
  /** Metric ids the budget applies to. */
  ids: RegExp;
  statistic: "max" | "median" | "p95";
  max: number;
  /** The statistic must stay under `max`, not merely at or under it. */
  exclusive?: boolean;
  reason: string;
}

export interface BudgetResult {
  exclusive?: boolean;
  max: number;
  over: boolean;
  reason: string;
  statistic: Budget["statistic"];
}

export const UI_BUDGETS: readonly Budget[] = [
  // The longest task in any run, as the acceptance criterion is worded.
  // Chromium reports only tasks over 50 ms, in whole milliseconds, so a
  // 50.4 ms task reads 50: the budget is "under 50 ms", which flags any
  // reported task.
  // Loading scenarios have no long-task budget: evaluating the bundle or
  // laying out 1,500 tables takes a task over 50 ms on every run, so a flag
  // there would say nothing. Their main metric has a budget instead.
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
    max: 100,
    reason: "Show the result of an input within 100 ms (RAIL response goal).",
    statistic: "p95",
  },
  {
    ids: /^ui\.type\.[a-z0-9-]+\.[a-z0-9]+(\.open)?$/,
    max: 50,
    reason:
      "Show each typed key within 50 ms (Studio's typing target, about 50 ms per keystroke).",
    statistic: "p95",
  },
  {
    ids: /^ui\.(page\.next\.r\d+(\.back)?|open\.large-values|schema\.many-tables)$/,
    max: 1000,
    reason:
      "Finish a navigation inside 1 s, so the user keeps their flow (RAIL).",
    statistic: "median",
  },
  {
    ids: /^ui\.(open\.cold|sidebar\.many-tables)$/,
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
    const result: BudgetResult = {
      ...(budget.exclusive ? { exclusive: true } : {}),
      max: budget.max,
      over: budget.exclusive ? value >= budget.max : value > budget.max,
      reason: budget.reason,
      statistic: budget.statistic,
    };

    return { ...metric, details: { ...metric.details, budget: result } };
  });
}

export function getBudgetResult(metric: BenchMetric): BudgetResult | undefined {
  return metric.details?.budget as BudgetResult | undefined;
}
