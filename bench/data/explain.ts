import type { Sql } from "postgres";

interface PlanNode {
  "Node Type": string;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Temp Read Blocks"?: number;
  "Temp Written Blocks"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

interface BufferCounts {
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Temp Read Blocks"?: number;
  "Temp Written Blocks"?: number;
}

export interface ExplainOutput {
  Plan: PlanNode;
  /** PostgreSQL 17+: turning the result rows into output, detoasting included. */
  Serialization?: BufferCounts & { Time?: number; "Output Volume"?: number };
  "Planning Time"?: number;
  "Execution Time"?: number;
}

export interface ExplainSummary {
  /** Sorted, without duplicates, for example ["Index Scan", "Limit"]. */
  planNodeTypes: string[];
  /**
   * Shared buffers the query touched (hit + read): the top plan node, which
   * includes its children and parallel workers, plus serialization, which
   * reads large (TOASTed) values. Planning buffers are left out: they depend
   * on what the catalog cache already holds.
   */
  sharedBlocks: number;
  sharedHitBlocks: number;
  sharedReadBlocks: number;
  tempReadBlocks: number;
  tempWrittenBlocks: number;
  planningTimeMs: number;
  executionTimeMs: number;
  /** PostgreSQL 17+ only: size of the result as the server sends it, in kB. */
  serializedKb?: number;
}

/** Whether the server supports `EXPLAIN (SERIALIZE)`, new in PostgreSQL 17. */
export async function supportsExplainSerialize(sql: Sql): Promise<boolean> {
  const [row] = await sql<{ version: string }[]>`
    select current_setting('server_version_num') as version
  `;
  return Number(row?.version) >= 170_000;
}

/**
 * Runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` for a query with its bound
 * parameters, plus `SERIALIZE TEXT` when `serialize` is set (PostgreSQL 17+).
 * This executes the query once more, untimed.
 */
export async function explainQuery(
  sql: Sql,
  query: { sql: string; parameters: readonly unknown[] },
  options: { serialize: boolean },
): Promise<ExplainOutput> {
  const explainOptions = options.serialize
    ? "analyze, buffers, serialize text, format json"
    : "analyze, buffers, format json";
  const [row] = await sql.unsafe<Array<{ "QUERY PLAN": ExplainOutput[] }>>(
    `explain (${explainOptions}) ${query.sql}`,
    query.parameters as never,
  );
  const output = row?.["QUERY PLAN"][0];

  if (!output) {
    throw new Error("EXPLAIN returned no plan");
  }

  return output;
}

/** Adds up the plans of every query a scenario sent. */
export function summarizePlans(
  outputs: readonly ExplainOutput[],
): ExplainSummary {
  const nodeTypes = new Set<string>();
  const summary: ExplainSummary = {
    planNodeTypes: [],
    sharedBlocks: 0,
    sharedHitBlocks: 0,
    sharedReadBlocks: 0,
    tempReadBlocks: 0,
    tempWrittenBlocks: 0,
    planningTimeMs: 0,
    executionTimeMs: 0,
  };

  for (const output of outputs) {
    collectNodeTypes(output.Plan, nodeTypes);

    for (const counts of [output.Plan, output.Serialization ?? {}]) {
      summary.sharedHitBlocks += counts["Shared Hit Blocks"] ?? 0;
      summary.sharedReadBlocks += counts["Shared Read Blocks"] ?? 0;
      summary.tempReadBlocks += counts["Temp Read Blocks"] ?? 0;
      summary.tempWrittenBlocks += counts["Temp Written Blocks"] ?? 0;
    }

    summary.planningTimeMs += output["Planning Time"] ?? 0;
    summary.executionTimeMs += output["Execution Time"] ?? 0;

    if (output.Serialization?.["Output Volume"] !== undefined) {
      summary.serializedKb =
        (summary.serializedKb ?? 0) + output.Serialization["Output Volume"];
    }
  }

  summary.sharedBlocks = summary.sharedHitBlocks + summary.sharedReadBlocks;
  summary.planNodeTypes = [...nodeTypes].sort();

  return summary;
}

function collectNodeTypes(node: PlanNode, into: Set<string>): void {
  into.add(node["Node Type"]);

  for (const child of node.Plans ?? []) {
    collectNodeTypes(child, into);
  }
}
