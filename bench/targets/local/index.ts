/**
 * The local target: Studio from a production build, served by the minimal
 * benchmark host against real PostgreSQL databases.
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Sql } from "postgres";

import { createBenchSqlClient } from "../../core/postgres";
import { createStudioDriver } from "../studio-driver";
import {
  BENCH_VIEWPORT,
  type BenchDatabase,
  type BenchTarget,
  type TargetSession,
} from "../types";
import { assertBenchBuild, buildPackage, bundleHostApp } from "./build";
import { startHost } from "./host";

type PostgresJsModule = typeof import("../../../data/postgresjs/index");
type BffModule = typeof import("../../../data/bff/index");

/**
 * Connections per database. The host runs one request fewer at a time, so
 * a connection is always free for Studio's executor to cancel a query.
 */
export const HOST_POOL_SIZE = 10;

export interface LocalTargetOptions {
  /** Connection strings by logical database. They carry credentials. */
  databases: Record<BenchDatabase, string>;
  /** Free of credentials, for example "PostgreSQL 17.12 (embedded)". */
  databaseLabel: string;
  repoRoot: string;
  /** Reuse `dist/` from an earlier `pnpm build`. */
  skipBuild?: boolean;
}

export function createLocalTarget(options: LocalTargetOptions): BenchTarget {
  return {
    capabilities: new Set(["bundle"]),
    kind: "local",
    label: `local production build, ${options.databaseLabel}`,
    start: (startOptions) => startLocalTarget(options, startOptions.log),
  };
}

async function startLocalTarget(
  options: LocalTargetOptions,
  log: (line: string) => void,
): Promise<TargetSession> {
  const { repoRoot } = options;

  if (options.skipBuild) {
    await assertBenchBuild(repoRoot);
  } else {
    await buildPackage(repoRoot, log);
  }

  log("bundling the benchmark page from dist/ (minified, React production)");
  const build = await bundleHostApp({ repoRoot });
  // The executor and error serializer users install, not the source files.
  const { createPostgresJSExecutor } = (await import(
    pathToFileURL(resolve(build.distDir, "data/postgresjs/index.js")).href
  )) as PostgresJsModule;
  const { serializeError } = (await import(
    pathToFileURL(resolve(build.distDir, "data/bff/index.js")).href
  )) as BffModule;

  const clients: Sql[] = [];
  const executors = new Map(
    Object.entries(options.databases).map(([database, connectionString]) => {
      const client = createBenchSqlClient(connectionString, {
        max: HOST_POOL_SIZE,
      });
      clients.push(client);

      return [database, createPostgresJSExecutor(client)] as const;
    }),
  );
  const closeClients = () =>
    Promise.all(clients.map((client) => client.end({ timeout: 5 })));
  let host: Awaited<ReturnType<typeof startHost>>;

  try {
    host = await startHost({
      assets: build.assets,
      executors,
      maxConcurrentQueries: HOST_POOL_SIZE - 1,
      renderHtml: renderHostHtml,
      serializeError,
      token: randomBytes(24).toString("base64url"),
    });
  } catch (error: unknown) {
    await closeClients();
    throw error;
  }

  log(`serving the production build at ${host.url}`);

  return {
    bundle: build.bundle,
    diagnostics: () => ({ ...host.stats() }),
    driver: createStudioDriver({
      urlFor: (database, hash) =>
        `${host.url}/?db=${encodeURIComponent(database)}${hash ? `#${hash}` : ""}`,
    }),
    newContext: (browser) => browser.newContext({ viewport: BENCH_VIEWPORT }),
    async stop() {
      await host.close();
      await closeClients();
    },
  };
}

export function renderHostHtml(token: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="studio-bench-token" content="${token}" />
    <title>Studio benchmark</title>
    <link rel="stylesheet" href="/app.css" />
    <style>html, body, #root { height: 100%; margin: 0; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`;
}
