import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Dependencies only the benchmark needs: `embedded-postgres` (about 310 MB of
 * PostgreSQL binaries on an arm64 Mac) and DuckDB (about 68 MB, generates the
 * TPC-H data). They live in
 * `bench/package.json` with their own lockfile instead of the root package,
 * so a plain `pnpm install` never downloads them. `pnpm bench:install`
 * installs them into `bench/node_modules`.
 *
 * They are loaded here with a non-literal specifier so that type checking,
 * linting and the default test run work without them. The interfaces below
 * describe only the parts of their APIs the benchmark uses.
 */

const BENCH_PACKAGE_DIRECTORY = fileURLToPath(new URL("../", import.meta.url));

export const BENCH_DEPENDENCIES = [
  "embedded-postgres",
  "@duckdb/node-api",
] as const;

export type BenchDependency = (typeof BENCH_DEPENDENCIES)[number];

export class BenchDependenciesMissingError extends Error {
  constructor(dependency: BenchDependency) {
    super(
      `The benchmark dependency ${dependency} is not installed. Run \`pnpm bench:install\` (it installs bench/package.json into bench/node_modules).`,
    );
    this.name = "BenchDependenciesMissingError";
  }
}

export function isBenchDependencyInstalled(
  dependency: BenchDependency,
): boolean {
  return existsSync(
    path.join(
      BENCH_PACKAGE_DIRECTORY,
      "node_modules",
      dependency,
      "package.json",
    ),
  );
}

export interface EmbeddedPostgresOptions {
  authMethod: "scram-sha-256" | "password" | "md5";
  databaseDir: string;
  onError: (messageOrError: unknown) => void;
  onLog: (message: string) => void;
  password: string;
  persistent: boolean;
  port: number;
  postgresFlags: string[];
  user: string;
}

export interface EmbeddedPostgresServer {
  initialise(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * The server's child process, once started. Not in embedded-postgres's
   * types: `stop()` waits for an `exit` event that never comes when the
   * process has already exited, so the harness checks this first.
   */
  process?: { exitCode: number | null; signalCode: string | null };
}

export type EmbeddedPostgresConstructor = new (
  options: EmbeddedPostgresOptions,
) => EmbeddedPostgresServer;

export async function loadEmbeddedPostgres(): Promise<EmbeddedPostgresConstructor> {
  const module = await importBenchDependency<{
    default: EmbeddedPostgresConstructor;
  }>("embedded-postgres");

  return module.default;
}

export interface DuckDBConnection {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<{ getRowObjectsJson(): unknown[] }>;
  closeSync(): void;
}

export interface DuckDBInstance {
  connect(): Promise<DuckDBConnection>;
  closeSync(): void;
}

export interface DuckDBModule {
  DuckDBInstance: {
    create(
      path: string,
      options?: Record<string, string>,
    ): Promise<DuckDBInstance>;
  };
}

export async function loadDuckDB(): Promise<DuckDBModule> {
  return await importBenchDependency<DuckDBModule>("@duckdb/node-api");
}

/** Imports a benchmark dependency, or says how to install it. */
async function importBenchDependency<T>(
  dependency: BenchDependency,
): Promise<T> {
  if (!isBenchDependencyInstalled(dependency)) {
    throw new BenchDependenciesMissingError(dependency);
  }

  const specifier: string = dependency;
  return (await import(specifier)) as T;
}
