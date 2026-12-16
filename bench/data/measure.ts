import type { Sql } from "postgres";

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
  supportsExplainSerialize,
} from "./explain";
import type { QueryScenario } from "./scenarios";

export interface ScenarioTarget {
  adapter: Adapter;
  bff: InProcessBff;
  /** A separate client for EXPLAIN, so it never shares Studio's connections. */
  explainSql: Sql;
  /** `EXPLAIN (SERIALIZE)` support, checked on first use. */
  explainSerialize?: boolean;
  close(): Promise<void>;
}

/**
 * Studio's Postgres adapter, wired as in the browser: the adapter builds the
 * SQL and sends it through Studio's BFF client to a server-side postgres.js
 * executor.
 */
export function createScenarioTarget(connectionString: string): ScenarioTarget {
  const serverSql = createBenchSqlClient(connectionString);
  const explainSql = createBenchSqlClient(connectionString, { max: 1 });
  const bff = createInProcessBff(createPostgresJSExecutor(serverSql));

  return {
    adapter: createPostgresAdapter({ executor: bff.executor }),
    bff,
    explainSql,
    close: async () => {
      await serverSql.end({ timeout: 5 });
      await explainSql.end({ timeout: 5 });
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
 * metric plus the deterministic metrics `.rows`, `.bytes`, `.queries` and,
 * from `EXPLAIN (ANALYZE, BUFFERS)` of the last measured run, `.buffers`.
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
  target.explainSerialize ??= await supportsExplainSerialize(target.explainSql);
  const explain = await explainRequests(
    target.explainSql,
    lastRequests,
    target.explainSerialize,
  );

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
  sql: Sql,
  requests: readonly RecordedRequest[],
  serialize: boolean,
): Promise<ExplainResult> {
  try {
    const plans: ExplainOutput[] = [];

    for (const request of requests) {
      plans.push(await explainQuery(sql, request, { serialize }));
    }

    return { ok: true, plans, summary: summarizePlans(plans) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
