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
  /** UTF-8 size of the JSON response body the server sent back. */
  responseBytes: number;
  /** Time the server spent in the executor, in ms. */
  serverMs: number;
  /**
   * Studio stopped waiting (its abort signal fired) before the server
   * answered, so the browser never read the response. `rows` and
   * `responseBytes` still describe what the server returned, and `serverMs`
   * is its full time.
   */
  abandoned?: boolean;
  error?: string;
}

export interface InProcessBff {
  /** Studio's BFF client: the executor Studio uses in the browser. */
  executor: Executor;
  /** Returns the requests since the last call and starts a new list. */
  takeRequests(): RecordedRequest[];
  /** Resolves once the server has finished every request, abandoned ones included. */
  whenIdle(): Promise<void>;
}

/**
 * Connects Studio's own BFF client (`createStudioBFFClient`, what runs in
 * the browser) to a server-side executor through an in-process `fetch`
 * instead of HTTP. The server half answers the `query` procedure the way
 * Studio's hosts do (see `demo/ppg-dev/server.ts`): run the query through
 * the executor and answer with `JSON.stringify([error, rows])`. So every
 * request is serialized, parsed and sized exactly as Studio ships it, minus
 * the network. Requests run concurrently on the executor's connection pool,
 * like a host with a pool; the repo demo instead runs one query at a time,
 * so there introspection's two parallel queries take turns.
 *
 * Like a browser's `fetch`, it rejects with the abort signal's reason as soon
 * as Studio aborts a request (its search gives up after 5 s), while the
 * server goes on with the query, as Studio's hosts do.
 */
export function createInProcessBff(serverExecutor: Executor): InProcessBff {
  let requests: RecordedRequest[] = [];
  const inFlight = new Set<Promise<unknown>>();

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

    const signal = init?.signal;
    signal?.throwIfAborted();

    let abandoned = false;
    const startedAt = performance.now();
    const serverWork = serverExecutor
      .execute(payload.query, { schema: payload.schema })
      .then(([error, rows]) => {
        const body = JSON.stringify([
          error ? serializeError(error) : null,
          rows,
        ]);

        requests.push({
          sql: payload.query.sql,
          parameters: payload.query.parameters,
          rows: rows?.length ?? 0,
          responseBytes: Buffer.byteLength(body, "utf8"),
          serverMs: performance.now() - startedAt,
          ...(abandoned ? { abandoned } : {}),
          ...(error ? { error: error.message } : {}),
        });

        return body;
      });
    // Tracks the server's work for whenIdle(); its outcome reaches Studio
    // through the race below.
    const settled: Promise<void> = serverWork
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => inFlight.delete(settled));
    inFlight.add(settled);

    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener(
        "abort",
        () => {
          abandoned = true;
          // A browser's fetch rejects with the signal's reason.
          const reason: unknown = signal.reason;
          reject(
            reason instanceof Error
              ? reason
              : new DOMException("This operation was aborted", "AbortError"),
          );
        },
        { once: true },
      );
    });
    const body = await Promise.race([serverWork, aborted]);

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
    async whenIdle() {
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
    },
  };
}
