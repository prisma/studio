/**
 * Studio demo against SQLite: `pnpm demo:sqlite`.
 *
 * The main demo (`pnpm demo:ppg`) only runs against Postgres. This one serves
 * the same Studio UI with the SQLite adapter over a `bun:sqlite` database, so
 * SQLite-only behaviour (declared types vs affinity, rowid columns, ...) can be
 * checked in a real browser and covered by Playwright e2e tests.
 *
 * - `STUDIO_DEMO_PORT` picks the port (default 4330).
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
const DATABASE_PATH = process.env.STUDIO_SQLITE_DEMO_DB ?? ":memory:";

const database = new Database(DATABASE_PATH, { create: true });

if (DATABASE_PATH === ":memory:") {
  database.exec(readFileSync(resolve(DEMO_ROOT, "seed.sql"), "utf8"));
}

function runQuery(query: Query<unknown>): unknown[] {
  const rows = database.prepare(query.sql).all(...query.parameters);
  const transformations = (query.transformations ?? {}) as Record<
    string,
    "json-parse" | undefined
  >;

  for (const row of rows) {
    for (const [column, transformation] of Object.entries(transformations)) {
      const value = row[column];

      if (transformation === "json-parse" && typeof value === "string") {
        row[column] = JSON.parse(value);
      }
    }

    for (const [column, value] of Object.entries(row)) {
      // BLOBs come back as Uint8Array; send them the way the Postgres demo
      // sends bytea (Buffer JSON), which Studio already renders.
      if (value instanceof Uint8Array) {
        row[column] = Buffer.from(value);
      }
    }
  }

  return rows;
}

function execute(query: Query<unknown>): [unknown, unknown?] {
  try {
    return [null, runQuery(query)];
  } catch (error: unknown) {
    return [serializeError(error)];
  }
}

async function handleQuery(request: Request): Promise<Response> {
  const payload = (await request.json()) as StudioBFFRequest;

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
    case "transaction":
      try {
        database.exec("BEGIN");
        const results = payload.queries.map(runQuery);
        database.exec("COMMIT");

        return Response.json([null, results]);
      } catch (error: unknown) {
        database.exec("ROLLBACK");

        return Response.json([serializeError(error)]);
      }
    default:
      // e.g. `sql-lint`: the SQLite adapter falls back to EXPLAIN-based lint.
      return new Response("Unsupported procedure", { status: 400 });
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
  hostname: "0.0.0.0",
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
