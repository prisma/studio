import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

import postgres, { type Sql } from "postgres";

import { createPostgresJSConnectionConfig } from "../../data/postgresjs";
import {
  type EmbeddedPostgresServer,
  loadEmbeddedPostgres,
} from "./bench-dependencies";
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

/**
 * Shortest password accepted for a database the harness did not start. The
 * password is removed from every log line and results file wherever it
 * appears, so a short one (such as `postgres`) would also match ordinary
 * text and corrupt the results.
 */
export const MIN_PASSWORD_LENGTH = 12;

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
 * Opens the database the benchmark runs on. When `STUDIO_BENCH_DATABASE_URL`
 * is set it uses that server, but only if the database is marked
 * disposable. The URL is only ever read from the environment, never from the
 * command line, so it stays out of shell history and process lists. Without
 * it, it starts a throwaway PostgreSQL server from the `embedded-postgres`
 * binaries (installed by `pnpm bench:install`) in a new temporary folder,
 * creates and marks `studio_bench`, and deletes everything on `close()`.
 */
export async function openBenchDatabase(
  options: {
    /** Defaults to `process.env`. */
    env?: Record<string, string | undefined>;
    log?: (line: string) => void;
  } = {},
): Promise<BenchDatabase> {
  const env = options.env ?? process.env;
  const log = options.log ?? (() => {});
  const connectionString = env[DATABASE_URL_ENV];

  if (connectionString !== undefined) {
    // An empty value is often a secret that didn't resolve. Starting a
    // throwaway server in its place would hide that.
    if (connectionString.trim() === "") {
      throw new Error(
        `${DATABASE_URL_ENV} is set but empty, so the benchmark won't start a throwaway server in its place. Set it to the connection string of a disposable database, or unset it.`,
      );
    }

    return await openExternalDatabase(connectionString, env);
  }

  return await startEmbeddedDatabase(log);
}

/** The same connection string, pointing at another database on the server. */
export function connectionStringForDatabase(
  connectionString: string,
  database: string,
): string {
  const url = new URL(connectionString);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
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
  given: string,
  env: Record<string, string | undefined>,
): Promise<BenchDatabase> {
  assertUsableConnectionString(given);

  // One password for the length rule, redaction and every client.
  const { connectionString } = resolveConnectionPassword(given, env);
  const secrets = getConnectionSecrets(connectionString);

  if (secrets.some((secret) => secret.length < MIN_PASSWORD_LENGTH)) {
    throw new NotDisposableDatabaseError(
      `Refusing to connect: the database password is shorter than ${MIN_PASSWORD_LENGTH} characters. The harness removes the password from every log line and results file, and a short password also matches ordinary text in them. Give the benchmark's database user a longer one, for example with ALTER ROLE <user> PASSWORD '<at least ${MIN_PASSWORD_LENGTH} characters>', and put it in ${DATABASE_URL_ENV}.`,
    );
  }

  const sql = await connectExternalDatabase(connectionString, secrets);

  try {
    try {
      await assertDisposableDatabase(sql);
    } catch (error) {
      throw new NotDisposableDatabaseError(
        redactSecrets(getMessage(error), secrets),
      );
    }

    const server = await getServerInfo(sql);

    return {
      connectionString,
      secrets,
      label: `PostgreSQL ${server.version} (database "${server.database}" from ${DATABASE_URL_ENV})`,
      postgresVersion: server.version,
      createdByHarness: false,
      close: async () => {},
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function startEmbeddedDatabase(
  log: (line: string) => void,
): Promise<BenchDatabase> {
  const EmbeddedPostgres = await loadEmbeddedPostgres();
  const dataRoot = await createTemporaryRoot("studio-bench-pg-");
  // On Ctrl-C, embedded-postgres's own exit hook stops the server and exits
  // the process, before close() has run or while it runs. Delete the folder
  // on exit anyway, until close() has deleted it.
  const removeOnExit = () => {
    try {
      removeFolder(dataRoot);
    } catch {
      // The process is exiting: there is nowhere left to report this.
    }
  };
  process.once("exit", removeOnExit);
  const password = randomBytes(24).toString("base64url");
  const user = "postgres";
  const serverLog: string[] = [];
  let server: EmbeddedPostgresServer | undefined;
  const close = async () => {
    if (server && isRunning(server)) {
      await server.stop().catch(() => {});
    }

    removeFolder(dataRoot);
    process.off("exit", removeOnExit);
  };

  try {
    const port = await getFreePort();
    server = new EmbeddedPostgres({
      authMethod: "scram-sha-256",
      databaseDir: path.join(dataRoot, "data"),
      onError: (message) => serverLog.push(String(message)),
      onLog: (message) => serverLog.push(message),
      password,
      // Only close() and the exit listener delete the folder. With
      // `persistent: false`, every stop() also deletes it, and on Ctrl-C the
      // exit hook's stop() and close()'s run at the same moment.
      persistent: true,
      port,
      postgresFlags: [
        "-c",
        "listen_addresses=127.0.0.1",
        "-c",
        "unix_socket_directories=",
      ],
      user,
    });
    log(`Starting a throwaway PostgreSQL server in ${dataRoot}`);
    // initdb reads the password from a file that embedded-postgres writes to
    // os.tmpdir(). Keep that file in our own folder, which only this user can
    // open, instead of a temporary folder other users may share.
    const startingServer = server;
    await withTemporaryDirectory(dataRoot, () => startingServer.initialise());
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
      postgresVersion = (await getServerInfo(sql)).version;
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

/**
 * Deletes the server's folder synchronously, so no other code can run while
 * it is half deleted: on Ctrl-C, embedded-postgres's exit hook calls
 * `process.exit()` as soon as the server has stopped, and the exit listener
 * would then delete the same tree at the same time as an async `rm`. Under
 * Bun 1.4.5 two overlapping recursive deletes can both return and leave the
 * folder, so the result is checked.
 */
function removeFolder(folder: string): void {
  rmSync(folder, { force: true, recursive: true });

  if (existsSync(folder)) {
    throw new Error(
      `Could not delete the throwaway server's folder ${folder}.`,
    );
  }
}

async function getServerInfo(
  sql: Sql,
): Promise<{ database: string; version: string }> {
  const [row] = await sql<{ database: string; version: string }[]>`
    select current_database() as database, current_setting('server_version') as version
  `;

  return {
    database: row?.database ?? "unknown",
    version: row?.version.split(" ")[0] ?? "unknown",
  };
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

async function connectExternalDatabase(
  connectionString: string,
  secrets: readonly string[],
): Promise<Sql> {
  let sql: Sql | undefined;

  try {
    sql = createBenchSqlClient(connectionString, { max: 1 });
    await sql`select 1`;
    return sql;
  } catch (error) {
    await sql?.end({ timeout: 5 });
    throw new Error(
      `Could not connect to the database in ${DATABASE_URL_ENV}: ${redactSecrets(getMessage(error), secrets)}`,
    );
  }
}

/**
 * The message of an error. Node reports a host whose every address failed
 * (such as `localhost` on both ::1 and 127.0.0.1) as an `AggregateError`
 * with an empty message, so that one gives the messages it holds.
 */
function getMessage(error: unknown): string {
  if (error instanceof AggregateError && error.message === "") {
    return error.errors.map(getMessage).join("; ");
  }

  return error instanceof Error ? error.message : String(error);
}

/**
 * Resolves the one password a connection uses, the way postgres.js does: the
 * URL's own, or else `PGPASSWORD` (from `env`, then from the process, which
 * postgres.js reads by itself). A password from `PGPASSWORD` is written into
 * the returned URL, so every later client uses the password that was checked
 * and redacted, whatever its environment.
 */
export function resolveConnectionPassword(
  connectionString: string,
  env: Record<string, string | undefined>,
): { connectionString: string; password: string | undefined } {
  const url = new URL(connectionString);

  if (url.password) {
    return { connectionString, password: decodeURIComponent(url.password) };
  }

  const password = env.PGPASSWORD || process.env.PGPASSWORD || undefined;

  if (!password) {
    return { connectionString, password: undefined };
  }

  url.password = encodeURIComponent(password);
  return { connectionString: url.toString(), password };
}

function isRunning(server: EmbeddedPostgresServer): boolean {
  const child = server.process;
  return (
    child !== undefined && child.exitCode === null && child.signalCode === null
  );
}

/** The variables `os.tmpdir()` reads: `TMPDIR` on POSIX, `TEMP` or `TMP` on Windows. */
const TEMPORARY_DIRECTORY_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;
let temporaryDirectoryQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs `action` once no other call redirects `os.tmpdir()`. Never call it
 * again from inside `action`: that call would wait for itself.
 */
function whileTemporaryDirectoryIsOriginal<T>(
  action: () => Promise<T>,
): Promise<T> {
  const result = temporaryDirectoryQueue.then(action, action);
  temporaryDirectoryQueue = result.catch(() => undefined);
  return result;
}

/**
 * Creates a new folder in the original `os.tmpdir()`, never inside a folder
 * another server's start has redirected it to.
 */
export function createTemporaryRoot(prefix: string): Promise<string> {
  return whileTemporaryDirectoryIsOriginal(() =>
    mkdtemp(path.join(os.tmpdir(), prefix)),
  );
}

/**
 * Runs `action` with `os.tmpdir()` pointing at `directory`, then restores the
 * previous values, also when `action` fails. Overlapping calls run one after
 * the other, so none restores a value another call set.
 */
export async function withTemporaryDirectory<T>(
  directory: string,
  action: () => Promise<T>,
): Promise<T> {
  return await whileTemporaryDirectoryIsOriginal(async () => {
    const previous = TEMPORARY_DIRECTORY_VARIABLES.map(
      (name) => [name, process.env[name]] as const,
    );

    for (const name of TEMPORARY_DIRECTORY_VARIABLES) {
      process.env[name] = directory;
    }

    try {
      return await action();
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });
}
