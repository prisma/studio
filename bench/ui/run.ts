/**
 * `pnpm bench:ui`: the browser benchmark.
 *
 * Builds Studio for production, serves it with the local benchmark host
 * against a throwaway (or `STUDIO_BENCH_DATABASE_URL`) PostgreSQL server,
 * runs every scenario in headless Chromium, prints a summary and writes
 * `bench-results/ui-<UTC timestamp>.json`.
 *
 * Flags:
 *   --runs <n>      measured runs per scenario (default 5)
 *   --warmup <n>    warmup runs per scenario, not recorded (default 1)
 *   --only <text>   only scenarios whose id contains <text> (repeatable)
 *   --scale <n>     dataset scale, 1 is full size (default 1)
 *   --skip-build    reuse dist/ from an earlier `pnpm build`
 *   --headed        show the browser
 *   --out <dir>     results folder (default bench-results)
 *   --list          print the scenario ids and exit
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium } from "playwright";

import { captureEnvironment, captureStudioInfo } from "../core/environment";
import type { BenchMetric, BenchResults } from "../core/format";
import { DATABASE_URL_ENV, openBenchDatabase } from "../core/postgres";
import { redactSecrets } from "../core/redact";
import { RESULTS_DIRECTORY, writeResults } from "../core/write-results";
import { createLocalTarget } from "../targets/local/index";
import { applyBudgets, getBudgetResult } from "./budgets";
import { seedUiDatasets, UI_DATASETS } from "./datasets";
import { failedMetric, formatUiSummary, toMetrics } from "./report";
import type { RunValues, Scenario, ScenarioContext } from "./scenario";
import { createScenarios } from "./scenarios";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** Credentials of the databases in use; stripped from every line printed. */
const secrets: string[] = [];

export interface UiBenchOptions {
  headed: boolean;
  list: boolean;
  measuredRuns: number;
  only: string[];
  out: string;
  scale: number;
  skipBuild: boolean;
  warmupRuns: number;
}

export function parseUiBenchArgs(argv: readonly string[]): UiBenchOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      headed: { default: false, type: "boolean" },
      list: { default: false, type: "boolean" },
      only: { multiple: true, type: "string" },
      out: { default: RESULTS_DIRECTORY, type: "string" },
      runs: { default: "5", type: "string" },
      scale: { default: "1", type: "string" },
      "skip-build": { default: false, type: "boolean" },
      warmup: { default: "1", type: "string" },
    },
    strict: true,
  });
  const measuredRuns = parseInteger("--runs", values.runs, 1);
  const warmupRuns = parseInteger("--warmup", values.warmup, 0);
  const scale = Number(values.scale);

  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
    throw new Error("--scale must be a number above 0 and at most 1");
  }

  return {
    headed: values.headed,
    list: values.list,
    measuredRuns,
    only: values.only ?? [],
    out: values.out,
    scale,
    skipBuild: values["skip-build"],
    warmupRuns,
  };
}

function parseInteger(flag: string, value: string, min: number): number {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`${flag} must be a whole number of at least ${min}`);
  }

  return parsed;
}

/** Log lines with every known credential replaced. Reads `secrets` per line. */
export function createBenchLog(
  secrets: readonly string[],
  write: (line: string) => void = console.info,
): (line: string) => void {
  return (line) => write(`[bench:ui] ${redactSecrets(line, secrets)}`);
}

/** A failed scenario's message, redacted, for the log and the results file. */
export function failureMessage(
  error: unknown,
  secrets: readonly string[],
): string {
  return redactSecrets(
    error instanceof Error ? error.message : String(error),
    secrets,
  );
}

export function selectScenarios(
  scenarios: readonly Scenario[],
  only: readonly string[],
): Scenario[] {
  if (only.length === 0) {
    return [...scenarios];
  }

  const selected = scenarios.filter((scenario) =>
    only.some((text) => scenario.id.includes(text)),
  );

  if (selected.length === 0) {
    throw new Error(
      `No scenario id contains ${only.map((text) => `"${text}"`).join(" or ")}`,
    );
  }

  return selected;
}

async function runScenario(
  scenario: Scenario,
  context: ScenarioContext,
  options: UiBenchOptions,
): Promise<RunValues[]> {
  const warmup = scenario.runs?.warmup ?? options.warmupRuns;
  const measured = scenario.runs?.measured ?? options.measuredRuns;
  const runs: RunValues[] = [];

  for (let index = 0; index < warmup; index++) {
    await scenario.run(context);
  }

  for (let index = 0; index < measured; index++) {
    runs.push(await scenario.run(context));
  }

  return runs;
}

async function main(): Promise<number> {
  const options = parseUiBenchArgs(process.argv.slice(2));
  const scenarios = selectScenarios(createScenarios(), options.only);

  if (options.list) {
    for (const scenario of scenarios) {
      console.info(`${scenario.id.padEnd(24)} ${scenario.title}`);
    }
    return 0;
  }

  const log = createBenchLog(secrets);
  const startedAt = new Date().toISOString();
  const db = await openBenchDatabase({
    connectionString: process.env[DATABASE_URL_ENV],
    log,
  });
  secrets.push(...db.secrets);

  try {
    const seeded = await seedUiDatasets(db, { log, scale: options.scale });
    const target = createLocalTarget({
      databaseLabel: db.label,
      databases: seeded.connectionStrings,
      repoRoot: REPO_ROOT,
      skipBuild: options.skipBuild,
    });
    const session = await target.start({ log });
    const browser = await chromium.launch({ headless: !options.headed });
    const metrics: BenchMetric[] = [];

    try {
      const context: ScenarioContext = {
        browser,
        datasets: UI_DATASETS,
        driver: session.driver,
        log,
        session,
      };

      for (const scenario of scenarios) {
        const dataset = scenario.dataset(UI_DATASETS);

        if (
          scenario.requires?.some(
            (capability) => !target.capabilities.has(capability),
          )
        ) {
          log(
            `skipping ${scenario.id}: the ${target.kind} target cannot run it`,
          );
          continue;
        }

        log(`running ${scenario.id}`);
        const scenarioStartedAt = performance.now();

        try {
          const runs = await runScenario(scenario, context, options);
          metrics.push(...toMetrics(scenario, runs, dataset));
        } catch (error: unknown) {
          const message = failureMessage(error, secrets);
          log(`${scenario.id} failed: ${message}`);
          metrics.push(failedMetric(scenario, dataset, message));
        }

        log(
          `${scenario.id} took ${((performance.now() - scenarioStartedAt) / 1000).toFixed(1)} s`,
        );
      }

      log(`host: ${JSON.stringify(session.diagnostics?.() ?? {})}`);

      const results: BenchResults = {
        config: {
          measuredRuns: options.measuredRuns,
          warmupRuns: options.warmupRuns,
        },
        datasets: seeded.info,
        environment: captureEnvironment({
          browser: `Chromium ${browser.version()}`,
          postgres: db.postgresVersion,
        }),
        metrics: applyBudgets(metrics),
        schemaVersion: 1,
        startedAt,
        studio: captureStudioInfo(REPO_ROOT),
        suite: "ui",
        target: { kind: target.kind, label: target.label },
      };

      console.info(`\n${formatUiSummary(scenarios, results.metrics)}\n`);

      const path = await writeResults(results, {
        directory: resolve(REPO_ROOT, options.out),
        secrets,
      });
      log(`results written to ${path}`);

      const over = results.metrics.filter(
        (metric) => getBudgetResult(metric)?.over,
      );
      if (over.length > 0) {
        log(`${over.length} metric(s) over budget (reported, not failed)`);
      }

      return results.metrics.some((metric) => metric.error) ? 1 : 0;
    } finally {
      await browser.close();
      await session.stop();
    }
  } finally {
    await db.close();
  }
}

if (import.meta.main) {
  main().then(
    (code) => {
      // Not process.exit(): it would skip the database server's exit hooks.
      process.exitCode = code;
    },
    (error: unknown) => {
      const message =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`[bench:ui] ${redactSecrets(message, secrets)}`);
      process.exit(1);
    },
  );
}
