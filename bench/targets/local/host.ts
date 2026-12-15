/**
 * A minimal HTTP host for the local benchmark target.
 *
 * It serves a production build of Studio and answers Studio's BFF requests
 * (`POST /api/query`) against real PostgreSQL databases. Unlike the repo demo
 * host, it runs requests concurrently (up to the connection pool size) and
 * cancels a query in PostgreSQL when the browser abandons its request, so a
 * benchmark is never stuck behind a query nobody waits for.
 *
 * It listens on 127.0.0.1 only and accepts BFF requests only from its own page:
 * the request must carry the per-run token from the HTML, have a JSON content
 * type, and name this host in its `Host` header.
 */
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import type { Executor } from "../../../data/executor";
import type { Query } from "../../../data/query";

export const BENCH_TOKEN_HEADER = "x-studio-bench-token";
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

export interface HostAsset {
  body: Buffer;
  contentType: string;
}

export interface HostOptions {
  /** Static files by request path, for example `/app.js`. */
  assets: ReadonlyMap<string, HostAsset>;
  /** Executors by database key, the `db` query parameter of a BFF request. */
  executors: ReadonlyMap<string, Executor>;
  /** Builds the HTML page; it must hand `token` to the client. */
  renderHtml(token: string): string;
  serializeError: (error: unknown) => unknown;
  token: string;
  maxBodyBytes?: number;
}

export interface HostStats {
  /** BFF requests the browser abandoned before the answer was sent. */
  abortedRequests: number;
  /** Highest number of BFF requests running at the same time. */
  maxConcurrentRequests: number;
  requests: number;
}

export interface RunningHost {
  url: string;
  stats(): HostStats;
  close(): Promise<void>;
}

// No parameter properties: Node runs this file by stripping types only.
class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function startHost(options: HostOptions): Promise<RunningHost> {
  const allowedHosts = new Set<string>();
  const handler = createHostHandler(options, allowedHosts);
  const server = createServer((request, response) => {
    void handler.handle(request, response);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const { port } = server.address() as AddressInfo;
  allowedHosts.add(`127.0.0.1:${port}`);
  allowedHosts.add(`localhost:${port}`);

  return {
    url: `http://127.0.0.1:${port}`,
    stats: handler.stats,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function createHostHandler(
  options: HostOptions,
  allowedHosts: ReadonlySet<string>,
) {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const stats: HostStats = {
    abortedRequests: 0,
    maxConcurrentRequests: 0,
    requests: 0,
  };
  let running = 0;

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (!allowedHosts.has(request.headers.host ?? "")) {
        throw new HttpError(403, "Unknown host");
      }

      const url = new URL(request.url ?? "/", "http://host.invalid");

      if (url.pathname === "/api/query") {
        await handleQuery(request, response, url);
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        throw new HttpError(405, "Method Not Allowed");
      }

      if (url.pathname === "/") {
        send(
          response,
          200,
          "text/html; charset=utf-8",
          options.renderHtml(options.token),
        );
        return;
      }

      const asset = options.assets.get(url.pathname);

      if (!asset) {
        throw new HttpError(404, "Not Found");
      }

      send(response, 200, asset.contentType, asset.body);
    } catch (error: unknown) {
      if (response.headersSent) {
        response.destroy();
        return;
      }

      if (error instanceof HttpError) {
        send(
          response,
          error.status,
          "text/plain; charset=utf-8",
          error.message,
        );
        return;
      }

      send(response, 500, "text/plain; charset=utf-8", "Internal Server Error");
    }
  }

  async function handleQuery(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (request.method !== "POST") {
      throw new HttpError(405, "Method Not Allowed");
    }

    if (request.headers[BENCH_TOKEN_HEADER] !== options.token) {
      throw new HttpError(403, "Missing or wrong benchmark token");
    }

    const contentType = request.headers["content-type"] ?? "";

    if (!/^application\/json(;|$)/i.test(contentType)) {
      throw new HttpError(415, "Expected application/json");
    }

    const executor = options.executors.get(url.searchParams.get("db") ?? "");

    if (!executor) {
      throw new HttpError(404, "Unknown database");
    }

    const payload = parsePayload(await readBody(request, maxBodyBytes));
    const abortController = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) {
        stats.abortedRequests += 1;
        abortController.abort();
      }
    });

    stats.requests += 1;
    running += 1;
    stats.maxConcurrentRequests = Math.max(
      stats.maxConcurrentRequests,
      running,
    );

    try {
      const result = await runProcedure(
        executor,
        payload,
        abortController.signal,
        options.serializeError,
      );

      if (!abortController.signal.aborted) {
        send(response, 200, "application/json", JSON.stringify(result));
      }
    } finally {
      running -= 1;
    }
  }

  return { handle, stats: () => ({ ...stats }) };
}

type BffPayload =
  | { procedure: "query"; query: Query<unknown>; schema?: string }
  | { procedure: "sequence"; sequence: [Query<unknown>, Query<unknown>] }
  | { procedure: "transaction"; queries: Query<unknown>[] };

export function parsePayload(body: string): BffPayload {
  let payload: unknown;

  try {
    payload = JSON.parse(body);
  } catch {
    throw new HttpError(400, "Invalid JSON payload");
  }

  if (!isRecord(payload)) {
    throw new HttpError(400, "Expected a JSON object");
  }

  switch (payload.procedure) {
    case "query":
      if (
        !isQuery(payload.query) ||
        (payload.schema !== undefined && typeof payload.schema !== "string")
      ) {
        throw new HttpError(400, "Invalid query payload");
      }

      return {
        procedure: "query",
        query: payload.query,
        schema: payload.schema,
      };
    case "sequence":
      if (
        !Array.isArray(payload.sequence) ||
        payload.sequence.length !== 2 ||
        !payload.sequence.every(isQuery)
      ) {
        throw new HttpError(400, "Invalid sequence payload");
      }

      return {
        procedure: "sequence",
        sequence: payload.sequence as [Query<unknown>, Query<unknown>],
      };
    case "transaction":
      if (
        !Array.isArray(payload.queries) ||
        payload.queries.length === 0 ||
        !payload.queries.every(isQuery)
      ) {
        throw new HttpError(400, "Invalid transaction payload");
      }

      return { procedure: "transaction", queries: payload.queries };
    default:
      throw new HttpError(400, "Unsupported procedure");
  }
}

async function runProcedure(
  executor: Executor,
  payload: BffPayload,
  abortSignal: AbortSignal,
  serializeError: (error: unknown) => unknown,
): Promise<unknown> {
  if (payload.procedure === "query") {
    const [error, result] = await executor.execute(payload.query, {
      abortSignal,
      schema: payload.schema,
    });

    return [error ? serializeError(error) : null, result];
  }

  if (payload.procedure === "sequence") {
    const [first, second] = payload.sequence;
    const [firstError, firstResult] = await executor.execute(first, {
      abortSignal,
    });

    if (firstError) {
      return [[serializeError(firstError)]];
    }

    const [secondError, secondResult] = await executor.execute(second, {
      abortSignal,
    });

    return [
      [null, firstResult],
      secondError ? [serializeError(secondError)] : [null, secondResult],
    ];
  }

  if (!executor.executeTransaction) {
    throw new HttpError(501, "Transactions are not supported");
  }

  const [error, result] = await executor.executeTransaction(payload.queries, {
    abortSignal,
  });

  return [error ? serializeError(error) : null, result];
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(request.headers["content-length"] ?? "0");

    if (declaredLength > maxBytes) {
      request.resume();
      reject(new HttpError(413, "Payload Too Large"));
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;

    request.on("data", (chunk: Buffer) => {
      total += chunk.length;

      if (total > maxBytes) {
        request.removeAllListeners("data");
        request.resume();
        reject(new HttpError(413, "Payload Too Large"));
        return;
      }

      chunks.push(chunk);
    });
    request.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.once("error", reject);
  });
}

function send(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: Buffer | string,
): void {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQuery(value: unknown): value is Query<unknown> {
  return (
    isRecord(value) &&
    typeof value.sql === "string" &&
    Array.isArray(value.parameters)
  );
}
