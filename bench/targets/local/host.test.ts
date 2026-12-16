import { EventEmitter } from "node:events";
import {
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { connect } from "node:net";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { createStudioBFFClient } from "../../../data/bff/index";
import type { Executor } from "../../../data/executor";
import { createPostgresAdapter } from "../../../data/postgres-core/index";
import {
  BENCH_TOKEN_HEADER,
  createHostHandler,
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

/** Resolves with the promise's value, or "timed out" after `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | "timed out"> {
  return Promise.race([
    promise,
    new Promise<"timed out">((resolve) =>
      setTimeout(() => resolve("timed out"), ms),
    ),
  ]);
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
    maxConcurrentQueries: 8,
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

/** Sends raw bytes, so nothing normalises the request, and returns the status line. */
function rawRequest(head: string): Promise<string> {
  const { port } = new URL(host!.url);

  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1");
    let answer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (answer += chunk));
    socket.once("close", () => resolve(answer.split("\r\n")[0] ?? ""));
    socket.once("error", reject);
    socket.end(`${head}\r\n\r\n`);
  });
}

function hostHeader() {
  return `Host: ${new URL(host!.url).host}\r\nConnection: close`;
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

  it("answers unknown paths and other methods with 4xx", async () => {
    await start();

    expect((await fetch(`${host!.url}/missing.js`)).status).toBe(404);
    expect((await fetch(`${host!.url}/`, { method: "POST" })).status).toBe(405);
  });

  it.each([
    "/../package.json",
    "/%2e%2e/package.json",
    "/..%2fpackage.json",
    "/..\\package.json",
    "/app.js/../../package.json",
  ])("serves nothing outside its assets for %s", async (path) => {
    await start();

    expect(await rawRequest(`GET ${path} HTTP/1.1\r\n${hostHeader()}`)).toBe(
      "HTTP/1.1 404 Not Found",
    );
  });

  it("answers an upgrade request as a plain request", async () => {
    await start();

    expect(
      await rawRequest(
        `GET / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nHost: ${new URL(host!.url).host}`,
      ),
    ).toBe("HTTP/1.1 200 OK");
  });

  it.each([
    ["a malformed path", "GET //[ HTTP/1.1"],
    ["a malformed absolute URL", "GET http://[ HTTP/1.1"],
    ["CONNECT", "CONNECT 127.0.0.1:443 HTTP/1.1"],
    ["a line that is not HTTP", "HELLO"],
  ])("answers %s with 4xx", async (_name, requestLine) => {
    await start();

    expect(await rawRequest(`${requestLine}\r\n${hostHeader()}`)).toMatch(
      /^HTTP\/1\.1 4\d\d /,
    );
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
    ["sql-lint without sql", 400, { procedure: "sql-lint" }, {}],
    [
      "sql-lint with a non-string schema",
      400,
      { procedure: "sql-lint", schema: 5, sql: "select 1" },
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

  it("returns an executor that throws as a serialized error, not a 500", async () => {
    await start({
      executors: new Map([
        [
          "main",
          {
            execute: () => Promise.reject(new Error("connection lost")),
          } as Executor,
        ],
      ]),
    });

    const response = await query(validQuery);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { message: "connection lost", name: "Error" },
      null,
    ]);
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

  it("runs at most maxConcurrentQueries per database, so one connection stays free to cancel", async () => {
    const gate = deferred<void>();
    let started = 0;
    const twoStarted = deferred<void>();
    const executor: Executor = {
      async execute() {
        started += 1;
        if (started === 2) twoStarted.resolve();
        await gate.promise;
        return [null, []] as never;
      },
    };
    await start({
      executors: new Map([["main", executor]]),
      maxConcurrentQueries: 2,
    });

    const requests = [query(validQuery), query(validQuery), query(validQuery)];
    await twoStarted.promise;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(started).toBe(2);

    gate.resolve();
    expect(
      (await Promise.all(requests)).map((answer) => answer.status),
    ).toEqual([200, 200, 200]);
    expect(started).toBe(3);
    expect(host!.stats().maxConcurrentRequests).toBe(2);
  });

  it("limits each database on its own, so a busy database never holds up another", async () => {
    const gate = deferred<void>();
    const mainStarted = deferred<void>();
    await start({
      executors: new Map([
        [
          "main",
          {
            async execute() {
              mainStarted.resolve();
              await gate.promise;
              return [null, []] as never;
            },
          },
        ],
        ["manyTables", okExecutor],
      ]),
      maxConcurrentQueries: 1,
    });

    const busy = query(validQuery);
    await mainStarted.promise;

    try {
      const other = await within(
        query(validQuery, { db: "manyTables" }),
        2_000,
      );

      expect(other).not.toBe("timed out");
      expect((other as Response).status).toBe(200);
    } finally {
      gate.resolve();
      await busy;
    }
  });

  it("frees the request slot after a request it refuses", async () => {
    // okExecutor has no transactions, so the host answers 501.
    await start({ maxConcurrentQueries: 1 });

    const refused = await query({
      procedure: "transaction",
      queries: [validQuery.query],
    });
    expect(refused.status).toBe(501);
    const next = await within(query(validQuery), 2_000);

    expect(next).not.toBe("timed out");
    expect((next as Response).status).toBe(200);
  });

  it("frees the request slot when the executor throws", async () => {
    let calls = 0;
    await start({
      executors: new Map([
        [
          "main",
          {
            execute(query) {
              calls += 1;
              return calls === 1
                ? Promise.reject(new Error("connection lost"))
                : okExecutor.execute(query);
            },
          } as Executor,
        ],
      ]),
      maxConcurrentQueries: 1,
    });

    expect((await query(validQuery)).status).toBe(200);
    const next = await within(query(validQuery), 2_000);

    expect(next).not.toBe("timed out");
    expect(await (next as Response).json()).toEqual([
      null,
      [{ sql: "select 1" }],
    ]);
  });

  it("never runs a waiting request the browser abandoned", async () => {
    const gate = deferred<void>();
    const firstStarted = deferred<void>();
    let started = 0;
    const executor: Executor = {
      async execute() {
        started += 1;
        firstStarted.resolve();
        await gate.promise;
        return [null, []] as never;
      },
    };
    await start({
      executors: new Map([["main", executor]]),
      maxConcurrentQueries: 1,
    });

    const first = query(validQuery);
    await firstStarted.promise;
    const controller = new AbortController();
    const waiting = query(validQuery, { signal: controller.signal }).catch(
      () => "abandoned",
    );
    // Abort only once the host has read the body and queued the request.
    while (host!.stats().requests < 2) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort();
    expect(await waiting).toBe("abandoned");
    // The host learns of the abort when the connection closes.
    while (host!.stats().abortedRequests < 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    gate.resolve();
    expect((await first).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toBe(1);
  });

  it("does not run a query whose browser left while the body was arriving", async () => {
    let started = 0;
    const handler = createHostHandler(
      {
        assets: new Map(),
        executors: new Map([
          [
            "main",
            {
              execute: () => {
                started += 1;
                return Promise.resolve([null, []] as never);
              },
            },
          ],
        ]),
        maxConcurrentQueries: 8,
        renderHtml: () => "",
        serializeError: (error) => error,
        token: TOKEN,
      },
      new Set(["bench.test"]),
    );
    const request = Object.assign(new PassThrough(), {
      headers: {
        "content-type": "application/json",
        host: "bench.test",
        [BENCH_TOKEN_HEADER]: TOKEN,
      },
      method: "POST",
      url: "/api/query?db=main",
    }) as unknown as IncomingMessage;
    const response = Object.assign(new EventEmitter(), {
      destroy() {},
      end() {},
      headersSent: false,
      writableFinished: false,
      writeHead() {},
    }) as unknown as ServerResponse;

    const handled = handler.handle(request, response);
    // The browser goes away, then the rest of the body arrives.
    response.emit("close");
    (request as unknown as PassThrough).end(JSON.stringify(validQuery));
    await handled;

    expect(started).toBe(0);
  });
});

describe("benchmark host: SQL lint", () => {
  function bffAdapter() {
    return createPostgresAdapter({
      executor: createStudioBFFClient({
        customHeaders: { [BENCH_TOKEN_HEADER]: TOKEN },
        url: `${host!.url}/api/query?db=main`,
      }),
    });
  }

  it("lints through the executor, as Studio's BFF does", async () => {
    const seen: unknown[] = [];
    await start({
      executors: new Map([
        [
          "main",
          {
            ...okExecutor,
            lintSql(details, options) {
              seen.push({ aborted: options?.abortSignal?.aborted, details });
              return Promise.resolve([
                null,
                { diagnostics: [], schemaVersion: details.schemaVersion },
              ]);
            },
          },
        ],
      ]),
    });

    const response = await query({
      procedure: "sql-lint",
      schema: "public",
      schemaVersion: "v1",
      sql: "select 1",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      null,
      { diagnostics: [], schemaVersion: "v1" },
    ]);
    expect(seen).toEqual([
      {
        aborted: false,
        details: { schema: "public", schemaVersion: "v1", sql: "select 1" },
      },
    ]);
  });

  it("returns a lint error in the BFF answer shape", async () => {
    await start({
      executors: new Map([
        [
          "main",
          {
            ...okExecutor,
            lintSql: () => Promise.resolve([new Error("lint failed")]),
          },
        ],
      ]),
    });

    const response = await query({ procedure: "sql-lint", sql: "select 1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { message: "lint failed", name: "Error" },
      null,
    ]);
  });

  it("lets Studio fall back to EXPLAIN when the executor cannot lint", async () => {
    const executed: string[] = [];
    await start({
      executors: new Map([
        [
          "main",
          {
            execute(query) {
              executed.push(query.sql);
              return Promise.resolve([null, []] as never);
            },
          },
        ],
      ]),
    });

    const [error] = await bffAdapter().sqlLint!(
      { sql: "select 1" },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(executed).toEqual([expect.stringMatching(/^EXPLAIN /)]);
  });
});
