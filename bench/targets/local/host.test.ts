import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import type { Executor } from "../../../data/executor";
import {
  BENCH_TOKEN_HEADER,
  type HostOptions,
  type RunningHost,
  startHost,
} from "./host";

const TOKEN = "test-token";

let host: RunningHost | undefined;

afterEach(async () => {
  await host?.close();
  host = undefined;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const okExecutor: Executor = {
  execute: (query) => Promise.resolve([null, [{ sql: query.sql }]] as never),
};

async function start(overrides: Partial<HostOptions> = {}) {
  host = await startHost({
    assets: new Map([
      [
        "/app.js",
        { body: Buffer.from("// app"), contentType: "application/javascript" },
      ],
    ]),
    executors: new Map([["main", okExecutor]]),
    maxBodyBytes: 1024,
    renderHtml: (token) =>
      `<meta name="studio-bench-token" content="${token}">`,
    serializeError: (error) => ({
      message: error instanceof Error ? error.message : String(error),
      name: "Error",
    }),
    token: TOKEN,
    ...overrides,
  });

  return host;
}

function query(
  body: unknown,
  init: {
    db?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
) {
  return fetch(`${host!.url}/api/query?db=${init.db ?? "main"}`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      [BENCH_TOKEN_HEADER]: TOKEN,
      ...init.headers,
    },
    method: "POST",
    signal: init.signal,
  });
}

const validQuery = {
  procedure: "query",
  query: { parameters: [], sql: "select 1" },
};

describe("benchmark host: pages and assets", () => {
  it("serves the page with the per-run token and the built assets", async () => {
    await start();

    const page = await fetch(`${host!.url}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`content="${TOKEN}"`);

    const script = await fetch(`${host!.url}/app.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("application/javascript");
  });

  it("answers unknown paths, traversal and other methods with 4xx", async () => {
    await start();

    expect((await fetch(`${host!.url}/missing.js`)).status).toBe(404);
    expect((await fetch(`${host!.url}/../package.json`)).status).toBe(404);
    expect((await fetch(`${host!.url}/%2e%2e/package.json`)).status).toBe(404);
    expect((await fetch(`${host!.url}/`, { method: "POST" })).status).toBe(405);
  });

  it("refuses a request that names another host", async () => {
    await start();
    const { port } = new URL(host!.url);

    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        {
          headers: { Host: `other.example:${port}` },
          host: "127.0.0.1",
          path: "/",
          port,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.once("error", reject);
      request.end();
    });

    expect(status).toBe(403);
  });
});

describe("benchmark host: /api/query input checks", () => {
  it.each([
    ["no token", 403, validQuery, { headers: { [BENCH_TOKEN_HEADER]: "" } }],
    [
      "a wrong token",
      403,
      validQuery,
      { headers: { [BENCH_TOKEN_HEADER]: "nope" } },
    ],
    [
      "a form content type",
      415,
      validQuery,
      { headers: { "Content-Type": "text/plain" } },
    ],
    ["an unknown database", 404, validQuery, { db: "other" }],
    ["invalid JSON", 400, "{", {}],
    ["a JSON array", 400, [], {}],
    ["JSON null", 400, "null", {}],
    ["an unknown procedure", 400, { procedure: "drop" }, {}],
    [
      "a query without sql",
      400,
      { procedure: "query", query: { parameters: [] } },
      {},
    ],
    [
      "a query with numeric sql",
      400,
      { procedure: "query", query: { parameters: [], sql: 1 } },
      {},
    ],
    [
      "parameters that are not a list",
      400,
      { procedure: "query", query: { parameters: "x", sql: "select 1" } },
      {},
    ],
    ["a non-string schema", 400, { ...validQuery, schema: 5 }, {}],
    [
      "a one-query sequence",
      400,
      { procedure: "sequence", sequence: [validQuery.query] },
      {},
    ],
    [
      "an empty transaction",
      400,
      { procedure: "transaction", queries: [] },
      {},
    ],
    [
      "the sql-lint procedure",
      400,
      { procedure: "sql-lint", sql: "select 1" },
      {},
    ],
  ] as const)("answers %s with %i", async (_name, status, body, init) => {
    await start();

    const response = await query(body, init);

    expect(response.status).toBe(status);
  });

  it("answers GET with 405", async () => {
    await start();

    const response = await fetch(`${host!.url}/api/query?db=main`, {
      headers: { [BENCH_TOKEN_HEADER]: TOKEN },
    });

    expect(response.status).toBe(405);
  });

  it("answers a body over the limit with 413, with or without a length", async () => {
    await start();
    const big = JSON.stringify({ ...validQuery, padding: "x".repeat(2048) });

    expect((await query(big)).status).toBe(413);

    const streamed = await fetch(`${host!.url}/api/query?db=main`, {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      // Streams the body without a Content-Length header.
      duplex: "half",
      headers: {
        "Content-Type": "application/json",
        [BENCH_TOKEN_HEADER]: TOKEN,
      },
      method: "POST",
    } as RequestInit);

    expect(streamed.status).toBe(413);
  });

  it("runs a valid query and returns Studio's BFF answer shape", async () => {
    await start();

    const response = await query(validQuery);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([null, [{ sql: "select 1" }]]);
  });

  it("returns a query error as a serialized error, not an HTTP error", async () => {
    await start({
      executors: new Map([
        [
          "main",
          {
            execute: () => Promise.resolve([new Error("syntax error")]),
          } as Executor,
        ],
      ]),
    });

    const response = await query(validQuery);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { message: "syntax error", name: "Error" },
      null,
    ]);
  });
});

describe("benchmark host: concurrency and cancellation", () => {
  it("runs requests at the same time instead of one after another", async () => {
    const gate = deferred<void>();
    let started = 0;
    const bothStarted = deferred<void>();
    const executor: Executor = {
      async execute() {
        started += 1;
        if (started === 2) bothStarted.resolve();
        await gate.promise;
        return [null, []] as never;
      },
    };
    await start({ executors: new Map([["main", executor]]) });

    const first = query(validQuery);
    const second = query(validQuery);
    // Both reach the database before either finishes.
    await bothStarted.promise;
    gate.resolve();
    await Promise.all([first, second]);

    expect(host!.stats().maxConcurrentRequests).toBe(2);
  });

  it("aborts the query when the browser abandons the request", async () => {
    const signalSeen = deferred<AbortSignal>();
    const aborted = deferred<void>();
    const executor: Executor = {
      execute(_query, options) {
        const signal = options!.abortSignal!;
        signalSeen.resolve(signal);
        return new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted.resolve();
            resolve([new Error("aborted")]);
          });
        });
      },
    };
    await start({ executors: new Map([["main", executor]]) });
    const controller = new AbortController();

    const pending = query(validQuery, { signal: controller.signal }).catch(
      () => "client aborted",
    );
    const signal = await signalSeen.promise;
    expect(signal.aborted).toBe(false);

    controller.abort();
    await aborted.promise;

    expect(signal.aborted).toBe(true);
    expect(await pending).toBe("client aborted");
    expect(host!.stats().abortedRequests).toBe(1);
  });
});
