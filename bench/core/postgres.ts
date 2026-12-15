import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

import postgres, { type Sql } from "postgres";

import { createPostgresJSConnectionConfig } from "../../data/postgresjs";
import { loadEmbeddedPostgres } from "./bench-dependencies";
import {
  assertDisposableDatabase,
  assertUsableConnectionString,
  markDatabaseDisposable,
  NotDisposableDatabaseError,
} from "./guard";
import { getConnectionSecrets, redactSecrets } from "./redact";

export const BENCH_DATABASE_NAME = "studio_bench";

/** Environment variable for a disposable server the harness did not start. */
export const DATABASE_URL_ENV = "STUDIO_BENCH_DATABASE_URL";

export interface BenchDatabase {
  /** Includes credentials: pass it to clients, never print it. */
  connectionString: string;
  /** Strings to strip from every log line and results file. */
  secrets: string[];
  /** Description without credentials, for logs and results. */
  label: string;
  /** Server version, for example "17.12". */
  postgresVersion: string;
  createdByHarness: boolean;
  /** Stops and deletes a server the harness started. No-op otherwise. */
  close(): Promise<void>;
}

/**
 * Opens the database the benchmark runs on. With `connectionString` (from
 * `STUDIO_BENCH_DATABASE_URL`) it uses that server, but only if the database
 * is marked disposable. Without it, it starts a throwaway PostgreSQL server
 * from the `embedded-postgres` binaries (installed by `pnpm bench:install`)
 * in a new temporary folder, creates and marks `studio_bench`, and deletes
 * everything on `close()`.
 */
export async function openBenchDatabase(
  options: { connectionString?: string; log?: (line: string) => void } = {},
): Promise<BenchDatabase> {
  const log = options.log ?? (() => {});

  if (options.connectionString) {
    return await openExternalDatabase(options.connectionString);
  }

  return await startEmbeddedDatabase(log);
}

/** A postgres.js client configured the way Studio's hosts configure theirs. */
export function createBenchSqlClient(
  connectionString: string,
  options: postgres.Options<Record<string, postgres.PostgresType>> = {},
): Sql {
  const config = createPostgresJSConnectionConfig(connectionString);

  return postgres(config.connectionString, {
    ...config.options,
    onnotice: () => {},
    ...options,
  });
}

async function openExternalDatabase(
  connectionString: string,
): Promise<BenchDatabase> {
  assertUsableConnectionString(connectionString);

  const secrets = getConnectionSecrets(connectionString);
  const sql = createBenchSqlClient(connectionString, { max: 1 });

  try {
    await assertDisposableDatabase(sql);
    const postgresVersion = await getServerVersion(sql);

    return {
      connectionString,
      secrets,
      label: `PostgreSQL ${postgresVersion} (from ${DATABASE_URL_ENV})`,
      postgresVersion,
      createdByHarness: false,
      close: async () => {},
    };
  } catch (error) {
    if (error instanceof NotDisposableDatabaseError) {
      throw error;
    }

    throw new Error(
      `Could not open the database from ${DATABASE_URL_ENV}: ${redactSecrets(getMessage(error), secrets)}`,
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function startEmbeddedDatabase(
  log: (line: string) => void,
): Promise<BenchDatabase> {
  const EmbeddedPostgres = await loadEmbeddedPostgres();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-bench-pg-"));
  const password = randomBytes(24).toString("base64url");
  const port = await getFreePort();
  const user = "postgres";
  const serverLog: string[] = [];
  const server = new EmbeddedPostgres({
    authMethod: "scram-sha-256",
    databaseDir: path.join(dataRoot, "data"),
    onError: (message) => serverLog.push(String(message)),
    onLog: (message) => serverLog.push(message),
    password,
    persistent: false,
    port,
    postgresFlags: [
      "-c",
      "listen_addresses=127.0.0.1",
      "-c",
      "unix_socket_directories=",
    ],
    user,
  });
  const close = async () => {
    await server.stop().catch(() => {});
    await rm(dataRoot, { force: true, recursive: true });
  };

  try {
    log(`Starting a throwaway PostgreSQL server in ${dataRoot}`);
    await server.initialise();
    await server.start();

    const adminUrl = `postgres://${user}:${password}@127.0.0.1:${port}/postgres`;
    const admin = createBenchSqlClient(adminUrl, { max: 1 });

    try {
      await admin.unsafe(`create database ${BENCH_DATABASE_NAME}`);
      await markDatabaseDisposable(admin, BENCH_DATABASE_NAME);
    } finally {
      await admin.end({ timeout: 5 });
    }

    const connectionString = `postgres://${user}:${password}@127.0.0.1:${port}/${BENCH_DATABASE_NAME}`;
    const sql = createBenchSqlClient(connectionString, { max: 1 });
    let postgresVersion: string;

    try {
      await assertDisposableDatabase(sql);
      postgresVersion = await getServerVersion(sql);
    } finally {
      await sql.end({ timeout: 5 });
    }

    return {
      connectionString,
      secrets: [password],
      label: `PostgreSQL ${postgresVersion} (embedded, started by the harness)`,
      postgresVersion,
      createdByHarness: true,
      close,
    };
  } catch (error) {
    await close();
    const tail = serverLog.slice(-20).join("");

    throw new Error(
      redactSecrets(
        `Could not start the throwaway PostgreSQL server: ${getMessage(error)}${tail ? `\nServer log:\n${tail}` : ""}`,
        [password],
      ),
    );
  }
}

async function getServerVersion(sql: Sql): Promise<string> {
  const [row] = await sql<{ server_version: string }[]>`show server_version`;
  return row?.server_version.split(" ")[0] ?? "unknown";
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Could not find a free port"));
        }
      });
    });
  });
}

function getMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
