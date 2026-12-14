/**
 * Studio demo against SQLite: `pnpm demo:sqlite`.
 *
 * The main demo (`pnpm demo:ppg`) only runs against Postgres. This one serves
 * the same Studio UI with the SQLite adapter over a `bun:sqlite` database, so
 * SQLite-only behaviour (declared types vs affinity, rowid columns, ...) can be
 * checked in a real browser and covered by Playwright e2e tests.
 *
 * - `STUDIO_DEMO_PORT` picks the port (default 4330). It listens on 127.0.0.1
 *   only (`STUDIO_DEMO_HOST` overrides that) and only accepts same-origin JSON
 *   requests addressed to localhost or that host, because the query endpoint
 *   runs any SQL it is given.
 * - `STUDIO_SQLITE_DEMO_DB` opens an existing database file instead of the
 *   default in-memory one. The in-memory database is seeded from `seed.sql`
 *   and is gone when the process stops.
 * - Assets are built once at startup; restart the process to pick up changes.
 */
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Database } from "bun:sqlite";
import postcss, { type AcceptedPlugin } from "postcss";

import { serializeError, type StudioBFFRequest } from "../../data/bff";
import type { Query } from "../../data/query";
import pkg from "../../package.json" with { type: "json" };
import { getAllowedHosts } from "./allowed-hosts";
import { countSqliteStatements } from "./sqlite-statements";

declare const Bun: {
  build(options: {
    define?: Record<string, string>;
    entrypoints: string[];
    format: "esm";
    sourcemap: "inline";
    target: "browser";
  }): Promise<{
    logs: Array<{ message: string }>;
    outputs: Array<{
      arrayBuffer(): Promise<ArrayBuffer>;
      path: string;
      text(): Promise<string>;
    }>;
    success: boolean;
  }>;
  serve(options: {
    fetch(request: Request): Promise<Response> | Response;
    hostname?: string;
    port: number;
  }): unknown;
};

const DEMO_ROOT = fileURLToPath(new URL(".", import.meta.url));
const PROJECT_ROOT = resolve(DEMO_ROOT, "../..");
const PORT = Number.parseInt(process.env.STUDIO_DEMO_PORT ?? "4330", 10);
const HOST = process.env.STUDIO_DEMO_HOST?.trim() || "127.0.0.1";
const DATABASE_PATH = process.env.STUDIO_SQLITE_DEMO_DB ?? ":memory:";

// `safeIntegers` returns INTEGER values as bigint, so values above 2^53 are not
// silently rounded; `toJsonValue` turns them back into numbers when safe.
const database = new Database(DATABASE_PATH, {
  create: true,
  safeIntegers: true,
});

if (DATABASE_PATH === ":memory:") {
  database.exec(readFileSync(resolve(DEMO_ROOT, "seed.sql"), "utf8"));
}

/**
 * `bun:sqlite` compiles only the first statement of `sql` and silently ignores
 * the rest, so refuse input with more than one statement instead of reporting
 * success for work that never ran.
 */
function assertSingleStatement(sql: string): void {
  const count = countSqliteStatements(sql);

  if (count > 1) {
    throw new Error(
      `The SQLite demo runs one statement per query, but got ${count}. Run them one at a time.`,
    );
  }
}

/**
 * Converts a JSON query parameter into a value `bun:sqlite` binds as-is.
 * Unknown objects are refused: `bun:sqlite` would otherwise read them as named
 * bindings and store NULL without an error.
 */
function toBindValue(value: unknown, index: number): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (
    typeof value === "object" &&
    (value as { type?: unknown }).type === "Buffer" &&
    Array.isArray((value as { data?: unknown }).data) &&
    (value as { data: unknown[] }).data.every(
      (byte) =>
        Number.isInteger(byte) &&
        (byte as number) >= 0 &&
        (byte as number) <= 255,
    )
  ) {
    // Only bytes 0-255: `Uint8Array.from` would quietly wrap anything else.
    return Uint8Array.from((value as { data: number[] }).data);
  }

  throw new Error(
    `Unsupported query parameter at position ${index + 1}: ${JSON.stringify(value)}`,
  );
}

/** Makes a result value safe to send as JSON without changing it. */
function toJsonValue(value: unknown): unknown {
  // JSON has no Infinity or NaN (they'd arrive as null), so send them as text.
  if (typeof value === "number" && !Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value === "bigint") {
    const asNumber = Number(value);

    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }

  // BLOBs come back as Uint8Array; send them the way the Postgres demo sends
  // bytea (Buffer JSON), which Studio already renders.
  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }

  return value;
}

function runQuery(query: Query<unknown>): unknown[] {
  assertSingleStatement(query.sql);

  const rows = database
    .prepare(query.sql)
    .all(...query.parameters.map(toBindValue));
  const transformations = (query.transformations ?? {}) as Record<
    string,
    "json-parse" | undefined
  >;

  // Copy each row into a new object: `bun:sqlite` rows silently ignore writes
  // to number-like keys (the "1" column of `select 1`), which would leave a
  // bigint behind that JSON can't encode. No prototype, so a column named
  // `__proto__` stays a column.
  return rows.map((row) => {
    const result = Object.create(null) as Record<string, unknown>;

    for (const [column, value] of Object.entries(row)) {
      result[column] = toJsonValue(value);
    }

    for (const [column, transformation] of Object.entries(transformations)) {
      const value = result[column];

      if (transformation === "json-parse" && typeof value === "string") {
        result[column] = JSON.parse(value);
      }
    }

    return result;
  });
}

function execute(query: Query<unknown>): [unknown, unknown?] {
  try {
    return [null, runQuery(query)];
  } catch (error: unknown) {
    return [serializeError(error)];
  }
}

const ALLOWED_HOSTS = getAllowedHosts(HOST, PORT);

/**
 * The host of an `Origin` header, or `null` when it has none: the opaque
 * origin `null` (a sandboxed iframe or a `file:` page) or a value that isn't
 * a URL. Those are refused like any other foreign origin.
 */
function getOriginHost(origin: string): string | null {
  try {
    return new URL(origin).host || null;
  } catch {
    return null;
  }
}

const TRANSACTION_CONTROL_REGEX =
  /^(?:[\s;]|--[^\n]*(?:\n|$)|\/\*[\s\S]*?(?:\*\/|$))*(?:begin|commit|end|rollback|savepoint|release)\b/i;

/**
 * Whether `sql` starts (after comments and empty statements, which SQLite
 * skips: `;commit` still commits) with a statement that controls a
 * transaction. Inside a transaction batch those would end or split the
 * transaction the demo opened, so the batch's rollback couldn't undo them.
 */
function isTransactionControl(sql: string): boolean {
  return TRANSACTION_CONTROL_REGEX.test(sql);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQuery(value: unknown): value is Query<unknown> {
  return (
    isRecord(value) &&
    typeof value.sql === "string" &&
    Array.isArray(value.parameters) &&
    (value.transformations === undefined || isRecord(value.transformations))
  );
}

type DemoRequest = Extract<
  StudioBFFRequest,
  { procedure: "query" | "sequence" | "sql-lint" | "transaction" }
>;

/**
 * Checks a request body has the shape of a procedure this demo serves, so a
 * malformed body gets a 400 instead of failing halfway through.
 */
function parseDemoRequest(payload: unknown): DemoRequest | null {
  if (!isRecord(payload)) {
    return null;
  }

  switch (payload.procedure) {
    case "query":
      return isQuery(payload.query)
        ? (payload as unknown as DemoRequest)
        : null;
    case "sequence":
      return Array.isArray(payload.sequence) &&
        payload.sequence.length === 2 &&
        payload.sequence.every(isQuery)
        ? (payload as unknown as DemoRequest)
        : null;
    case "transaction":
      return Array.isArray(payload.queries) && payload.queries.every(isQuery)
        ? (payload as unknown as DemoRequest)
        : null;
    case "sql-lint":
      return typeof payload.sql === "string"
        ? (payload as unknown as DemoRequest)
        : null;
    default:
      return null;
  }
}

/**
 * Refuses requests a browser page on another origin could send: a Host this
 * server isn't, a foreign `Origin`, or a body that isn't JSON (a `text/plain`
 * POST needs no CORS preflight).
 */
function rejectUntrustedRequest(request: Request): Response | null {
  if (!ALLOWED_HOSTS.has(request.headers.get("host")?.toLowerCase() ?? "")) {
    return new Response("Unexpected Host header", { status: 403 });
  }

  const origin = request.headers.get("origin");

  if (origin != null && getOriginHost(origin) !== request.headers.get("host")) {
    return new Response("Cross-origin requests are not allowed", {
      status: 403,
    });
  }

  const contentType = request.headers.get("content-type") ?? "";

  if (!contentType.toLowerCase().startsWith("application/json")) {
    return new Response("Expected an application/json request body", {
      status: 415,
    });
  }

  return null;
}

async function handleQuery(request: Request): Promise<Response> {
  const rejection = rejectUntrustedRequest(request);

  if (rejection) {
    return rejection;
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return new Response("Invalid JSON payload", { status: 400 });
  }

  const payload = parseDemoRequest(body);

  if (!payload) {
    return new Response(
      "Expected a query, sequence, transaction or sql-lint request",
      { status: 400 },
    );
  }

  switch (payload.procedure) {
    case "query":
      return Response.json(execute(payload.query));
    case "sequence": {
      const [first, second] = payload.sequence;
      const firstResult = execute(first);

      return Response.json(
        firstResult[0] ? [firstResult] : [firstResult, execute(second)],
      );
    }
    case "transaction": {
      const control = payload.queries.find((query) =>
        isTransactionControl(query.sql),
      );

      if (control) {
        return Response.json([
          serializeError(
            new Error(
              `A transaction batch can't contain transaction control statements: ${control.sql.trim()}`,
            ),
          ),
        ]);
      }

      // Only roll back a transaction this request opened: if BEGIN fails
      // because one is already open, that one is left for its owner.
      let didBegin = false;

      try {
        database.exec("BEGIN");
        didBegin = true;
        const results = payload.queries.map(runQuery);
        database.exec("COMMIT");

        return Response.json([null, results]);
      } catch (error: unknown) {
        if (didBegin) {
          try {
            database.exec("ROLLBACK");
          } catch {
            // A statement in the transaction already ended it; report the
            // original error rather than the failed rollback.
          }
        }

        return Response.json([serializeError(error)]);
      }
    }
    case "sql-lint":
      // The SQLite adapter treats "not supported" as its cue to lint with
      // EXPLAIN instead (`shouldFallbackToExplainLint`).
      return new Response("sql-lint is not supported by the SQLite demo", {
        status: 501,
      });
  }
}

/** Non-JS build outputs (e.g. the Prisma logo), served by file name. */
const builtAssets = new Map<string, ArrayBuffer>();

async function buildScript(): Promise<string> {
  const result = await Bun.build({
    define: { VERSION_INJECTED_AT_BUILD_TIME: JSON.stringify(pkg.version) },
    entrypoints: [resolve(DEMO_ROOT, "client.tsx")],
    format: "esm",
    sourcemap: "inline",
    target: "browser",
  });
  const script = result.outputs.find((output) => output.path.endsWith(".js"));

  if (!result.success || !script) {
    throw new Error(result.logs.map((log) => log.message).join("\n"));
  }

  for (const output of result.outputs) {
    if (output !== script) {
      builtAssets.set(`/${basename(output.path)}`, await output.arrayBuffer());
    }
  }

  return await script.text();
}

async function buildStyles(): Promise<string> {
  const cssPath = resolve(PROJECT_ROOT, "ui/index.css");
  const config = (await import(
    pathToFileURL(resolve(PROJECT_ROOT, "postcss.config.mjs")).href
  )) as { default: { plugins: AcceptedPlugin[] } };
  const result = await postcss(config.default.plugins).process(
    readFileSync(cssPath, "utf8"),
    { from: cssPath },
  );

  return result.css;
}

const [appScript, appStyles] = await Promise.all([
  buildScript(),
  buildStyles(),
]);

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Studio + SQLite demo</title>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600&display=swap" />
    <link rel="stylesheet" href="/app.css" />
  </head>
  <body style="margin: 0; min-height: 100vh;">
    <div id="root" style="height: 100vh;"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>`;

Bun.serve({
  hostname: HOST,
  port: PORT,
  async fetch(request) {
    const { pathname } = new URL(request.url);

    switch (pathname) {
      case "/":
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      case "/app.js":
        return new Response(appScript, {
          headers: { "Content-Type": "application/javascript; charset=utf-8" },
        });
      case "/app.css":
        return new Response(appStyles, {
          headers: { "Content-Type": "text/css; charset=utf-8" },
        });
      case "/api/query":
        return await handleQuery(request);
      default: {
        const asset = builtAssets.get(pathname);

        return asset
          ? new Response(asset, {
              headers: {
                "Content-Type": pathname.endsWith(".svg")
                  ? "image/svg+xml"
                  : "application/octet-stream",
              },
            })
          : new Response("Not found", { status: 404 });
      }
    }
  },
});

console.info(
  `[demo:sqlite] Studio demo running at http://localhost:${PORT} (database: ${DATABASE_PATH})`,
);
