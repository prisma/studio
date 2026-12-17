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
 *   --scale <n>     dataset scale from 0.01 to 1, 1 is full size (default 1)
 *   --skip-build    reuse dist/, if the benchmark built it from this source
 *   --headed        show the browser
 *   --out <dir>     results folder (default bench-results)
 *   --list          print the scenario ids and exit
 */
import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { type Browser, chromium } from "playwright";

import { captureEnvironment, captureStudioInfo } from "../core/environment";
import type { BenchMetric, BenchResults } from "../core/format";
import {
  type BenchDatabase as OpenedDatabase,
  openBenchDatabase,
} from "../core/postgres";
import { redactSecrets } from "../core/redact";
import { RESULTS_DIRECTORY, writeResults } from "../core/write-results";
import { MIN_SCALE } from "../datasets/plan";
import {
  createLocalTarget,
  type LocalTargetOptions,
} from "../targets/local/index";
import type { BenchTarget } from "../targets/types";
import { applyBudgets, getBudgetResult } from "./budgets";
import { seedUiDatasets, UI_DATASETS } from "./datasets";
import { failedMetric, formatUiSummary, toMetrics } from "./report";
import type { RunValues, Scenario, ScenarioContext } from "./scenario";
import { createScenarios } from "./scenarios";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** Full size. `bench:data` goes further, but the UI scenarios stop here. */
const MAX_UI_SCALE = 1;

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
  const only = values.only ?? [];

  if (values.out.trim() === "") {
    throw new Error("--out must name a folder");
  }

  if (only.some((text) => text.trim() === "")) {
    throw new Error("--only must not be empty");
  }

  return {
    headed: values.headed,
    list: values.list,
    measuredRuns: parseInteger("--runs", values.runs, 1),
    only,
    out: values.out,
    scale: parseUiScale(values.scale),
    skipBuild: values["skip-build"],
    warmupRuns: parseInteger("--warmup", values.warmup, 0),
  };
}

function parseInteger(flag: string, value: string, min: number): number {
  if (!/^\d+$/.test(value) || Number(value) < min) {
    throw new Error(`${flag} must be a whole number of at least ${min}`);
  }

  return Number(value);
}

/** The datasets can't be seeded below `MIN_SCALE` (see bench/datasets). */
function parseUiScale(value: string): number {
  // Plain decimals only, as --runs takes plain integers.
  const scale = /^(\d+(\.\d*)?|\.\d+)$/.test(value)
    ? Number(value)
    : Number.NaN;

  if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_UI_SCALE) {
    throw new Error(
      `--scale must be a number from ${MIN_SCALE} to ${MAX_UI_SCALE}, for example 1 (full) or 0.01 (CI)`,
    );
  }

  return scale;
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

/**
 * Creates the results folder and checks it can be written to, so a run
 * doesn't lose its results at the very end.
 */
export async function prepareResultsDirectory(
  directory: string,
): Promise<void> {
  try {
    await mkdir(directory, { recursive: true });
    // Creating the results file needs search (x) permission too.
    await access(directory, constants.W_OK | constants.X_OK);
  } catch (error: unknown) {
    throw new Error(
      `The benchmark can't write results to ${directory}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Longest a single scenario run may take. At full scale the slowest takes
 * about 15 s; past this, something hangs, for example a page whose main
 * thread never yields, which no wait inside the page can notice.
 */
const RUN_TIMEOUT_MS = 10 * 60_000;
/** How long closing a hung run's pages may take before the run goes on. */
const CLOSE_TIMEOUT_MS = 10_000;
/** A run stopped by Ctrl-C exits as a shell reports SIGINT: 128 + 2. */
const INTERRUPTED_EXIT_CODE = 130;

async function runScenario(
  scenario: Scenario,
  context: ScenarioContext,
  options: UiBenchOptions,
  runTimeoutMs: number,
  interrupt: AbortSignal,
): Promise<RunValues[]> {
  const warmup = scenario.runs?.warmup ?? options.warmupRuns;
  const measured = scenario.runs?.measured ?? options.measuredRuns;
  const runs: RunValues[] = [];

  for (let index = 0; index < warmup + measured; index++) {
    const values = await runWithin(scenario, context, runTimeoutMs, interrupt);

    if (index >= warmup) {
      runs.push(values);
    }
  }

  return runs;
}

/**
 * One run of `scenario`, failed if it takes longer than `timeoutMs`. A run
 * that times out leaves its page open, so every page in the browser is
 * closed before the next scenario starts. After Ctrl-C (`interrupt`), no
 * run starts and the one in progress is not waited for.
 */
async function runWithin(
  scenario: Scenario,
  context: ScenarioContext,
  timeoutMs: number,
  interrupt: AbortSignal,
): Promise<RunValues> {
  if (interrupt.aborted) {
    throw new Error(`${scenario.id} was interrupted`);
  }

  const TIMED_OUT = Symbol("timed out");
  const INTERRUPTED = Symbol("interrupted");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onInterrupt = (): void => undefined;
  const interrupted = new Promise<typeof INTERRUPTED>((resolve) => {
    onInterrupt = () => resolve(INTERRUPTED);
  });
  interrupt.addEventListener("abort", onInterrupt, { once: true });

  try {
    const run = scenario.run(context);
    // A run given up on may still fail later. Nothing listens then.
    run.catch(() => undefined);
    const outcome = await Promise.race([
      run,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      }),
      interrupted,
    ]);

    if (outcome === INTERRUPTED) {
      throw new Error(`${scenario.id} was interrupted`);
    }

    if (outcome !== TIMED_OUT) {
      return outcome;
    }
  } finally {
    clearTimeout(timer);
    interrupt.removeEventListener("abort", onInterrupt);
  }

  await closeAllPages(context.browser);
  throw new Error(
    `${scenario.id} did not finish a run within ${timeoutMs / 1000} s`,
  );
}

async function closeAllPages(browser: Browser): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  await Promise.race([
    Promise.allSettled(browser.contexts().map((context) => context.close())),
    new Promise((resolve) => {
      timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** What a run uses from outside. Tests replace parts of it. */
export interface UiBenchDependencies {
  createTarget: (options: LocalTargetOptions) => BenchTarget;
  launchBrowser: (options: { headless: boolean }) => Promise<Browser>;
  /** Reads STUDIO_BENCH_DATABASE_URL, or starts a throwaway server. */
  openDatabase: (options: {
    log: (line: string) => void;
  }) => Promise<OpenedDatabase>;
  /**
   * Calls `listener` on the first Ctrl-C, unless the function it returns was
   * called first. A second Ctrl-C does what it would without the listener.
   */
  onInterrupt: (listener: () => void) => () => void;
  /** Longest one scenario run may take before it fails. */
  runTimeoutMs: number;
  scenarios: readonly Scenario[];
  seed: typeof seedUiDatasets;
  /** Where the log and the summary go. */
  write: (line: string) => void;
}

function defaultDependencies(): UiBenchDependencies {
  return {
    createTarget: createLocalTarget,
    async launchBrowser(options) {
      try {
        return await chromium.launch(options);
      } catch (error: unknown) {
        throw new Error(
          `Chromium did not start. Install it once with \`pnpm exec playwright install chromium\`. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    onInterrupt(listener) {
      process.once("SIGINT", listener);
      return () => process.off("SIGINT", listener);
    },
    openDatabase: (options) => openBenchDatabase(options),
    runTimeoutMs: RUN_TIMEOUT_MS,
    scenarios: createScenarios(),
    seed: seedUiDatasets,
    write: (line) => console.info(line),
  };
}

/**
 * Runs the selected scenarios and writes the results file. Returns the exit
 * code: 130 when Ctrl-C stopped the run, which then writes no results file,
 * 1 when a scenario failed, 0 otherwise (also when metrics are over budget).
 * Errors it throws are redacted.
 */
export async function runUiBench(
  options: UiBenchOptions,
  overrides: Partial<UiBenchDependencies> = {},
): Promise<number> {
  const dependencies = { ...defaultDependencies(), ...overrides };
  const scenarios = selectScenarios(dependencies.scenarios, options.only);

  if (options.list) {
    for (const scenario of scenarios) {
      dependencies.write(`${scenario.id.padEnd(24)} ${scenario.title}`);
    }
    return 0;
  }

  /** Credentials of the databases in use; stripped from every line printed. */
  const secrets: string[] = [];

  try {
    return await measure(options, dependencies, scenarios, secrets);
  } catch (error: unknown) {
    throw new Error(failureMessage(error, secrets));
  }
}

async function measure(
  options: UiBenchOptions,
  dependencies: UiBenchDependencies,
  scenarios: readonly Scenario[],
  secrets: string[],
): Promise<number> {
  const log = createBenchLog(secrets, dependencies.write);
  const resultsDirectory = resolve(REPO_ROOT, options.out);
  await prepareResultsDirectory(resultsDirectory);

  const startedAt = new Date().toISOString();
  const db = await dependencies.openDatabase({ log });
  secrets.push(...db.secrets);

  try {
    // Before seeding and building, so a missing Chromium shows at once.
    const browser = await dependencies.launchBrowser({
      headless: !options.headed,
    });
    // On Ctrl-C, Playwright closes Chromium and the throwaway server's exit
    // hook stops PostgreSQL, and each then exits the process. Until then the
    // run must not go on: scenarios would fail one by one on the closed
    // browser, and a results file of those failures reads like a real
    // failed run.
    const interrupt = new AbortController();
    const stopListening = dependencies.onInterrupt(() => interrupt.abort());

    try {
      const seeded = await dependencies.seed(db, {
        log,
        scale: options.scale,
      });
      const target = dependencies.createTarget({
        databaseLabel: db.label,
        databases: seeded.connectionStrings,
        repoRoot: REPO_ROOT,
        skipBuild: options.skipBuild,
      });
      const session = await target.start({ log });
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
          if (interrupt.signal.aborted) {
            break;
          }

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
            const runs = await runScenario(
              scenario,
              context,
              options,
              dependencies.runTimeoutMs,
              interrupt.signal,
            );
            metrics.push(...toMetrics(scenario, runs, dataset));
          } catch (error: unknown) {
            // Ctrl-C, not the scenario, ended the run.
            if (interrupt.signal.aborted) {
              break;
            }

            const message = failureMessage(error, secrets);
            log(`${scenario.id} failed: ${message}`);
            metrics.push(
              failedMetric(
                scenario,
                dataset,
                message,
                performance.now() - scenarioStartedAt,
              ),
            );
          }

          log(
            `${scenario.id} took ${((performance.now() - scenarioStartedAt) / 1000).toFixed(1)} s`,
          );
        }

        if (interrupt.signal.aborted) {
          log("interrupted: no results file written");
          return INTERRUPTED_EXIT_CODE;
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

        dependencies.write(
          `\n${formatUiSummary(scenarios, results.metrics)}\n`,
        );

        const path = await writeResults(results, {
          directory: resultsDirectory,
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
        await session.stop();
      }
    } finally {
      stopListening();
      await browser.close();
    }
  } finally {
    await db.close();
  }
}

if (import.meta.main) {
  Promise.resolve()
    .then(() => runUiBench(parseUiBenchArgs(process.argv.slice(2))))
    .then(
      (code) => {
        // Not process.exit(): it would skip the database server's exit hooks.
        process.exitCode = code;
      },
      (error: unknown) => {
        // The message only, as `bench:data` prints it; runUiBench redacted it.
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[bench:ui] ${redactSecrets(message, [])}`);
        process.exit(1);
      },
    );
}
