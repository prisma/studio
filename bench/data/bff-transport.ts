import {
  createStudioBFFClient,
  serializeError,
  type StudioBFFRequest,
} from "../../data/bff";
import type { Executor } from "../../data/executor";

export interface RecordedRequest {
  sql: string;
  parameters: readonly unknown[];
  /** Rows the database returned. */
  rows: number;
  /** UTF-8 size of the JSON response body the browser would receive. */
  responseBytes: number;
  /** Time the server spent in the executor, in ms. */
  serverMs: number;
  error?: string;
}

export interface InProcessBff {
  /** Studio's BFF client: the executor Studio uses in the browser. */
  executor: Executor;
  /** Returns the requests since the last call and starts a new list. */
  takeRequests(): RecordedRequest[];
}

/**
 * Connects Studio's own BFF client (`createStudioBFFClient`, what runs in
 * the browser) to a server-side executor through an in-process `fetch`
 * instead of HTTP. The server half does what Studio's hosts do for the
 * `query` procedure (see `demo/ppg-dev/server.ts`): run the query through
 * the executor and answer with `JSON.stringify([error, rows])`. So every
 * request is serialized, parsed and sized exactly as Studio ships it, minus
 * the network.
 */
export function createInProcessBff(serverExecutor: Executor): InProcessBff {
  let requests: RecordedRequest[] = [];

  const fetch = async (
    _input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const payload = JSON.parse(String(init?.body)) as StudioBFFRequest;

    if (payload.procedure !== "query") {
      return new Response(
        `The benchmark transport only serves "query", not "${payload.procedure}"`,
        { status: 400 },
      );
    }

    const startedAt = performance.now();
    const [error, rows] = await serverExecutor.execute(payload.query, {
      schema: payload.schema,
    });
    const serverMs = performance.now() - startedAt;
    const body = JSON.stringify([error ? serializeError(error) : null, rows]);

    requests.push({
      sql: payload.query.sql,
      parameters: payload.query.parameters,
      rows: rows?.length ?? 0,
      responseBytes: Buffer.byteLength(body, "utf8"),
      serverMs,
      ...(error ? { error: error.message } : {}),
    });

    return new Response(body, {
      headers: { "Content-Type": "application/json" },
      status: 200,
    });
  };

  return {
    executor: createStudioBFFClient({
      fetch,
      url: "http://studio-bench.invalid/bff",
    }),
    takeRequests() {
      const taken = requests;
      requests = [];
      return taken;
    },
  };
}
