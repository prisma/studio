import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `embedded-postgres` (≈310 MB on macOS) and DuckDB (≈70–100 MB) are only
 * needed to run the benchmark, so they live in `bench/package.json` with
 * their own lockfile instead of the root package. `pnpm bench:install`
 * installs them into `bench/node_modules`; the bench scripts run it first.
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
  runAndReadAll(sql: string): Promise<{
    getRowObjectsJson(): Record<string, unknown>[];
  }>;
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

async function importBenchDependency<T>(
  dependency: BenchDependency,
): Promise<T> {
  if (!isBenchDependencyInstalled(dependency)) {
    throw new BenchDependenciesMissingError(dependency);
  }

  const specifier: string = dependency;
  return (await import(specifier)) as T;
}
