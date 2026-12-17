import type { Adapter } from "../../data/adapter";
import { createPostgresAdapter } from "../../data/postgres-core";
import { createPostgresJSExecutor } from "../../data/postgresjs";
import type { BenchMetric, MetricUnit } from "../core/format";
import { createBenchSqlClient } from "../core/postgres";
import { measureRuns, summarizeSamples } from "../core/stats";
import {
  createInProcessBff,
  type InProcessBff,
  type RecordedRequest,
} from "./bff-transport";
import {
  type ExplainOutput,
  explainQuery,
  type ExplainSummary,
  summarizePlans,
} from "./explain";
import type { QueryScenario } from "./scenarios";

export interface ScenarioTarget {
  adapter: Adapter;
  bff: InProcessBff;
  /**
   * Where EXPLAIN connects. It opens a new connection for each scenario, so
   * it never shares Studio's connections, and its catalog cache is always
   * cold: `.buffers` then doesn't depend on which scenarios ran before.
   */
  connectionString: string;
  close(): Promise<void>;
}

/**
 * Studio's sessions and EXPLAIN's run in UTC, whatever the server's or the
 * machine's timezone: Studio's introspection returns the session's timezone
 * name, so `.bytes` would differ between a UTC CI runner and a laptop.
 */
const SESSION_OPTIONS = { connection: { TimeZone: "UTC" } };

/**
 * The query benchmark needs PostgreSQL 17 or later for `EXPLAIN (SERIALIZE)`,
 * which counts the buffers read while sending large values. One major
 * version also keeps `.buffers` comparable between machines.
 */
export function assertSupportedPostgres(version: string): void {
  const major = Number.parseInt(version, 10);

  if (!(major >= 17)) {
    throw new Error(
      `The query benchmark needs PostgreSQL 17 or later, for EXPLAIN (SERIALIZE); this server runs ${version}.`,
    );
  }
}

/**
 * Studio's Postgres adapter, wired as in the browser: the adapter builds the
 * SQL and sends it through Studio's BFF client to a server-side postgres.js
 * executor.
 */
export function createScenarioTarget(connectionString: string): ScenarioTarget {
  const serverSql = createBenchSqlClient(connectionString, SESSION_OPTIONS);
  const bff = createInProcessBff(createPostgresJSExecutor(serverSql));

  return {
    adapter: createPostgresAdapter({ executor: bff.executor }),
    bff,
    connectionString,
    close: async () => {
      await serverSql.end({ timeout: 5 });
    },
  };
}

interface ScenarioRun {
  /** How long Studio waited for the adapter call, in ms. */
  durationMs: number;
  error: string | null;
  requests: RecordedRequest[];
}

/**
 * Times a scenario (warmup runs, then measured runs) and returns its timing
 * metric (how long Studio waited), `.server` (how long the server worked,
 * also after Studio gave up), and the deterministic metrics `.rows`,
 * `.bytes`, `.queries` and, from `EXPLAIN (ANALYZE, BUFFERS)` of the last
 * measured run, `.buffers`.
 */
export async function measureScenario(
  scenario: QueryScenario,
  target: ScenarioTarget,
  options: { warmupRuns: number; measuredRuns: number },
): Promise<BenchMetric[]> {
  const { values } = await measureRuns<ScenarioRun>(async () => {
    target.bff.takeRequests();
    const startedAt = performance.now();
    const error = await scenario.run(target.adapter);
    const durationMs = performance.now() - startedAt;
    // When Studio gives up on a request (its search stops after 5 s), the
    // server goes on with the query. Wait for it outside the timing, so it
    // never slows the next run.
    await target.bff.whenIdle();
    return { durationMs, error, requests: target.bff.takeRequests() };
  }, options);
  const samples = values.map((run) => run.durationMs);

  const error = values.find((run) => run.error !== null)?.error ?? undefined;
  const lastRequests = values.at(-1)?.requests ?? [];
  const explain = await explainRequests(target.connectionString, lastRequests);

  const metric = (
    suffix: string | null,
    unit: MetricUnit,
    metricSamples: number[],
    extra: Partial<BenchMetric> = {},
  ): BenchMetric => ({
    id: suffix ? `${scenario.id}.${suffix}` : scenario.id,
    scenario: scenario.scenario,
    dataset: scenario.dataset,
    unit,
    kind: suffix ? "deterministic" : "timing",
    samples: metricSamples,
    ...summarizeSamples(metricSamples),
    ...extra,
  });

  const sum = (pick: (request: RecordedRequest) => number) =>
    values.map((run) => run.requests.reduce((total, r) => total + pick(r), 0));

  const explainDetails = explain.ok
    ? (({ planNodeTypes, ...totals }: ExplainSummary) => ({
        planNodeTypes,
        explain: totals,
        plans: explain.plans,
      }))(explain.summary)
    : { explainError: explain.error };

  return [
    metric(null, "ms", samples, {
      ...(error ? { error } : {}),
      details: {
        description: scenario.description,
        request: scenario.request,
        queries: lastRequests.map(
          ({ abandoned, parameters, responseBytes, rows, serverMs, sql }) => ({
            sql,
            parameters,
            rows,
            responseBytes,
            ...(abandoned ? { abandoned, serverMs } : {}),
          }),
        ),
        ...explainDetails,
      },
    }),
    metric(
      "server",
      "ms",
      sum((request) => request.serverMs),
      { kind: "timing" },
    ),
    metric(
      "rows",
      "count",
      sum((request) => request.rows),
    ),
    metric(
      "bytes",
      "bytes",
      sum((request) => request.responseBytes),
    ),
    metric(
      "queries",
      "count",
      sum(() => 1),
    ),
    ...(explain.ok
      ? [metric("buffers", "count", [explain.summary.sharedBlocks])]
      : []),
  ];
}

type ExplainResult =
  | { ok: true; plans: ExplainOutput[]; summary: ExplainSummary }
  | { ok: false; error: string };

async function explainRequests(
  connectionString: string,
  requests: readonly RecordedRequest[],
): Promise<ExplainResult> {
  const sql = createBenchSqlClient(connectionString, {
    ...SESSION_OPTIONS,
    max: 1,
  });

  try {
    const plans: ExplainOutput[] = [];

    for (const request of requests) {
      plans.push(await explainQuery(sql, request));
    }

    return { ok: true, plans, summary: summarizePlans(plans) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
