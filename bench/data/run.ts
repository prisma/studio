import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { Table } from "../../data/adapter";
import { captureEnvironment, captureStudioInfo } from "../core/environment";
import type { BenchMetric, BenchResults } from "../core/format";
import {
  type BenchDatabase,
  DATABASE_URL_ENV,
  MIN_PASSWORD_LENGTH,
  openBenchDatabase,
} from "../core/postgres";
import { redactSecrets } from "../core/redact";
import { formatSummary } from "../core/summary";
import { RESULTS_DIRECTORY, writeResults } from "../core/write-results";
import {
  parseScale,
  seedDatasets,
  type SeededDataset,
  toDatasetInfo,
} from "../datasets";
import {
  assertSupportedPostgres,
  createScenarioTarget,
  measureScenario,
} from "./measure";
import { buildScenarios, SCENARIO_IDS } from "./scenarios";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Credentials of the database in use, stripped from every line printed. */
const secrets: string[] = [];

const HELP = `Usage: pnpm bench:data [options]

Seeds the benchmark datasets into a disposable PostgreSQL server and times
the queries Studio sends for each scenario.

Options:
  --scale <n>    Dataset size. 1 = full (default), 0.01 = CI.
  --warmup <n>   Untimed runs before measuring each scenario (default 1).
  --runs <n>     Measured runs per scenario (default 5).
  --only <text>  Only time scenarios whose id (data.<scenario>.<dataset>)
                 contains <text>. Every dataset is still seeded.
  --out <dir>    Folder for the results file (default bench-results).
  --help         Show this help.

Without ${DATABASE_URL_ENV}, a throwaway PostgreSQL server is started and
deleted afterwards. With it, that database is used, but only if it is marked:
  COMMENT ON DATABASE <name> IS 'prisma-studio-bench: disposable';
and its password is at least ${MIN_PASSWORD_LENGTH} characters long. The server
must run PostgreSQL 17 or later.
`;

interface RunOptions {
  scale: number;
  warmupRuns: number;
  measuredRuns: number;
  only: string | undefined;
  outDirectory: string;
}

export function parseRunOptions(argv: string[]): RunOptions | "help" {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: "boolean" },
      only: { type: "string" },
      out: { type: "string" },
      runs: { type: "string" },
      scale: { type: "string" },
      warmup: { type: "string" },
    },
    strict: true,
  });

  if (values.help) {
    return "help";
  }

  if (
    values.only !== undefined &&
    !SCENARIO_IDS.some((id) => id.includes(values.only!))
  ) {
    throw new Error(
      `No scenario id contains "${values.only}". The scenarios are:\n  ${SCENARIO_IDS.join("\n  ")}`,
    );
  }

  return {
    scale: parseScale(values.scale),
    warmupRuns: parseCount("--warmup", values.warmup, 1, 0),
    measuredRuns: parseCount("--runs", values.runs, 5, 1),
    only: values.only,
    outDirectory: path.resolve(REPO_ROOT, values.out ?? RESULTS_DIRECTORY),
  };
}

function parseCount(
  flag: string,
  value: string | undefined,
  fallback: number,
  minimum: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const count = Number(value);

  if (!Number.isInteger(count) || count < minimum || count > 1_000) {
    throw new Error(`${flag} must be a whole number from ${minimum} to 1000.`);
  }

  return count;
}

async function main(): Promise<void> {
  const options = parseRunOptions(process.argv.slice(2));

  if (options === "help") {
    console.log(HELP);
    return;
  }

  const log = (line: string) => console.log(redactSecrets(line, secrets));
  const startedAt = new Date().toISOString();
  // Ctrl-C at any point, also while the server starts, stops the server and
  // deletes its folder before exiting.
  const opening = openBenchDatabase({ log });
  const closeOnSignal = () => {
    void opening
      .then(
        (database) => database.close(),
        () => undefined,
      )
      .finally(() => process.exit(130));
  };
  process.once("SIGINT", closeOnSignal);
  process.once("SIGTERM", closeOnSignal);

  let database: BenchDatabase;

  try {
    database = await opening;
  } catch (error) {
    process.off("SIGINT", closeOnSignal);
    process.off("SIGTERM", closeOnSignal);
    throw error;
  }

  secrets.push(...database.secrets);

  try {
    log(`Database: ${database.label}`);
    assertSupportedPostgres(database.postgresVersion);
    const seedStartedAt = performance.now();
    const datasets = await seedDatasets(database, {
      scale: options.scale,
      log,
    });
    log(
      `Seeded every dataset in ${((performance.now() - seedStartedAt) / 1000).toFixed(1)} s`,
    );

    const metrics = await runScenarios(datasets, options, log);
    const results: BenchResults = {
      schemaVersion: 1,
      suite: "data",
      target: { kind: "local", label: database.label },
      studio: captureStudioInfo(),
      environment: captureEnvironment({ postgres: database.postgresVersion }),
      datasets: toDatasetInfo(datasets, options.scale),
      startedAt,
      config: {
        warmupRuns: options.warmupRuns,
        measuredRuns: options.measuredRuns,
      },
      metrics,
    };
    const filePath = await writeResults(results, {
      directory: options.outDirectory,
      secrets,
    });

    console.log(`\n${redactSecrets(formatSummary(results), secrets)}\n`);
    log(`Results: ${filePath}`);
  } finally {
    process.off("SIGINT", closeOnSignal);
    process.off("SIGTERM", closeOnSignal);
    await database.close();
  }
}

/** Times every scenario (or those `options.only` picks) on seeded datasets. */
export async function runScenarios(
  datasets: readonly SeededDataset[],
  options: Pick<RunOptions, "warmupRuns" | "measuredRuns" | "only">,
  log: (line: string) => void,
): Promise<BenchMetric[]> {
  const dataset = (name: SeededDataset["name"]) =>
    datasets.find((candidate) => candidate.name === name)!;
  const main = createScenarioTarget(dataset("rows5m").connectionString);
  const manyTables = createScenarioTarget(
    dataset("tables1500").connectionString,
  );

  try {
    // Studio opens a table from its own introspection; so does the benchmark.
    const [error, introspection] = await main.adapter.introspect({
      abortSignal: new AbortController().signal,
    });

    if (error) {
      throw error;
    }

    const table = (seeded: SeededDataset): Table => {
      const found = introspection.schemas[seeded.schema]?.tables[seeded.table];

      if (!found) {
        throw new Error(
          `Introspection did not find ${seeded.schema}.${seeded.table}`,
        );
      }

      return found;
    };
    const scenarios = buildScenarios({
      lineitem: {
        table: table(dataset("tpch-lineitem")),
        rows: dataset("tpch-lineitem").rows,
      },
      rows5m: { table: table(dataset("rows5m")), rows: dataset("rows5m").rows },
      wide71: { table: table(dataset("wide71")) },
      largeValues: { table: table(dataset("largevalues")) },
    }).filter(
      (scenario) => !options.only || scenario.id.includes(options.only),
    );

    if (scenarios.length === 0) {
      throw new Error(`No scenario id contains "${options.only}".`);
    }

    const metrics: BenchMetric[] = [];

    for (const [index, scenario] of scenarios.entries()) {
      const target = scenario.database === "main" ? main : manyTables;
      const scenarioMetrics = await measureScenario(scenario, target, options);
      const [timing] = scenarioMetrics;

      log(
        `[${index + 1}/${scenarios.length}] ${scenario.id}: ${
          timing?.error
            ? `error: ${timing.error}`
            : `median ${timing?.median.toFixed(1)} ms, p95 ${timing?.p95.toFixed(1)} ms`
        }`,
      );
      metrics.push(...scenarioMetrics);
    }

    return metrics;
  } finally {
    await main.close();
    await manyTables.close();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(
      redactSecrets(
        error instanceof Error ? error.message : String(error),
        secrets,
      ),
    );
    process.exitCode = 1;
  });
}
