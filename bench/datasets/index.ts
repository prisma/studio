import type { Sql } from "postgres";

import type { DatasetInfo } from "../core/format";
import {
  assertDisposableDatabase,
  markDatabaseDisposable,
} from "../core/guard";
import {
  type BenchDatabase,
  connectionStringForDatabase,
  createBenchSqlClient,
} from "../core/postgres";
import { type DatasetPlan, getDatasetPlans } from "./plan";
import {
  seedLargeValuesTable,
  seedManyTables,
  seedRowsTable,
  seedWideTable,
} from "./stress";
import { seedTpch } from "./tpch";

export * from "./plan";

export interface SeededDataset extends DatasetPlan {
  /** Connection string of the dataset's database. Includes credentials. */
  connectionString: string;
  databaseName: string;
}

export interface SeedOptions {
  scale: number;
  log?: (line: string) => void;
}

/**
 * Seeds every dataset into `database` and its sibling database
 * `<name>_many_tables`, after checking that both are disposable. Drops the
 * harness's own tables first, so it can run again on the same server.
 */
export async function seedDatasets(
  database: BenchDatabase,
  options: SeedOptions,
): Promise<SeededDataset[]> {
  const log = options.log ?? (() => {});
  const plans = getDatasetPlans(options.scale);
  const plan = (name: DatasetPlan["name"]) =>
    plans.find((candidate) => candidate.name === name)!;
  const main = createBenchSqlClient(database.connectionString, { max: 1 });

  try {
    await assertDisposableDatabase(main);
    const mainName = await getDatabaseName(main);
    const manyTablesName = siblingDatabaseName(mainName);
    const manyTablesUrl = connectionStringForDatabase(
      database.connectionString,
      manyTablesName,
    );

    // Check the second database, then drop and re-create it, before writing
    // to the main one, so a refusal leaves the main database as it was.
    await assertDisposableIfPresent(main, manyTablesUrl, manyTablesName);
    await assertCanRecreate(main, manyTablesName);
    await recreateSiblingDatabase(main, manyTablesUrl, manyTablesName);

    await main.unsafe("drop schema if exists tpch cascade");
    await main.unsafe(
      "drop table if exists public.rows_5m, public.wide_71, public.large_values cascade",
    );

    const tpchRows = await timed(log, "tpch (TPC-H-derived)", () =>
      seedTpch(main, options.scale, log),
    );
    await timed(log, "rows_5m", () => seedRowsTable(main, plan("rows5m").rows));
    await timed(log, "wide_71", () => seedWideTable(main, plan("wide71").rows));
    await timed(log, "large_values", () =>
      seedLargeValuesTable(main, plan("largevalues").rows),
    );
    await timed(log, "vacuum analyze", () =>
      main.unsafe("vacuum (analyze)").then(() => undefined),
    );

    const manyTables = createBenchSqlClient(manyTablesUrl, { max: 1 });

    try {
      await assertDisposableDatabase(manyTables);
      await timed(log, "1,500 tables", () => seedManyTables(manyTables));
      await manyTables.unsafe("vacuum (analyze)");
    } finally {
      await manyTables.end({ timeout: 5 });
    }

    return plans.map((datasetPlan) => {
      const isMain = datasetPlan.database === "main";

      return {
        ...datasetPlan,
        rows:
          datasetPlan.name === "tpch-lineitem" ? tpchRows : datasetPlan.rows,
        connectionString: isMain ? database.connectionString : manyTablesUrl,
        databaseName: isMain ? mainName : manyTablesName,
      };
    });
  } finally {
    await main.end({ timeout: 5 });
  }
}

const SIBLING_SUFFIX = "_many_tables";
/** PostgreSQL's SQLSTATE for a missing privilege. */
const INSUFFICIENT_PRIVILEGE = "42501";
/** PostgreSQL cuts longer identifiers, which would break the next run's lookup. */
const MAX_IDENTIFIER_BYTES = 63;

/** The database the 1,500 tables go in: `<main>_many_tables`. */
export function siblingDatabaseName(mainName: string): string {
  const name = `${mainName}${SIBLING_SUFFIX}`;

  if (Buffer.byteLength(name, "utf8") > MAX_IDENTIFIER_BYTES) {
    throw new Error(
      `The database name is too long: the 1,500 tables go in "<name>${SIBLING_SUFFIX}", so the name may be at most ${MAX_IDENTIFIER_BYTES - SIBLING_SUFFIX.length} bytes.`,
    );
  }

  // The second database is reached through a URL, and postgres.js takes the
  // database name from the URL's path without decoding it.
  if (encodeURIComponent(mainName) !== mainName) {
    throw new Error(
      `The database name "${mainName}" has characters a connection URL must percent-encode, so the harness could not connect to "<name>${SIBLING_SUFFIX}". ASCII letters, digits, "_", "-" and "." are safe.`,
    );
  }

  return name;
}

/** The `datasets` entries of a results file. */
export function toDatasetInfo(
  datasets: readonly SeededDataset[],
  scale: number,
): DatasetInfo[] {
  return datasets.map(({ name, rows, source, tables }) => ({
    name,
    rows,
    tables,
    scale,
    source,
  }));
}

/**
 * Creates `name` on the same server and marks it disposable. A database of
 * that name left by an earlier run is dropped first, but only if it carries
 * the disposable mark.
 */
async function recreateSiblingDatabase(
  main: Sql,
  url: string,
  name: string,
): Promise<void> {
  if (await assertDisposableIfPresent(main, url, name)) {
    try {
      await main.unsafe(`drop database ${quoteIdentifier(name)} with (force)`);
    } catch (error) {
      // WITH (FORCE) ends the other sessions on `name`, and PostgreSQL
      // refuses to end some, such as a superuser's when this role is not one.
      if ((error as { code?: string }).code === INSUFFICIENT_PRIVILEGE) {
        throw new Error(
          `Seeding could not drop "${name}" to create it again (${(error as Error).message}). Another session is connected to it as a role this one may not disconnect: close that session, or seed as a superuser.`,
          { cause: error },
        );
      }

      throw error;
    }
  }

  await main.unsafe(`create database ${quoteIdentifier(name)}`);
  await markDatabaseDisposable(main, name);
}

/**
 * Checks that the role can drop an existing `name` and create it again, so
 * a missing privilege stops the run before seeding rather than after it.
 */
async function assertCanRecreate(main: Sql, name: string): Promise<void> {
  const [row] = await main<
    { canCreate: boolean; ownsExisting: boolean | null; role: string }[]
  >`
    select
      current_user as role,
      (select rolcreatedb or rolsuper from pg_roles where rolname = current_user) as "canCreate",
      (select pg_has_role(current_user, datdba, 'USAGE') from pg_database where datname = ${name}) as "ownsExisting"
  `;

  if (row!.ownsExisting === false) {
    throw new Error(
      `The role "${row!.role}" does not own "${name}", so seeding cannot drop and re-create it. Drop it as its owner, or seed as a role that owns it.`,
    );
  }

  if (!row!.canCreate) {
    throw new Error(
      `The role "${row!.role}" cannot create databases, and seeding needs to create "${name}" for the 1,500 tables. Give it CREATEDB (alter role ${quoteIdentifier(row!.role)} createdb) or use a role that has it.`,
    );
  }
}

/**
 * Returns whether database `name` exists on the server, after checking that
 * it carries the disposable mark if it does.
 */
async function assertDisposableIfPresent(
  main: Sql,
  url: string,
  name: string,
): Promise<boolean> {
  const [existing] = await main<{ datname: string }[]>`
    select datname from pg_database where datname = ${name}
  `;

  if (!existing) {
    return false;
  }

  const sibling = createBenchSqlClient(url, { max: 1 });

  try {
    await assertDisposableDatabase(sibling);
  } finally {
    await sibling.end({ timeout: 5 });
  }

  return true;
}

async function getDatabaseName(sql: Sql): Promise<string> {
  const [row] = await sql<
    { name: string }[]
  >`select current_database() as name`;
  return row!.name;
}

async function timed<T>(
  log: (line: string) => void,
  label: string,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  const result = await run();
  log(
    `Seeded ${label} in ${((performance.now() - startedAt) / 1000).toFixed(1)} s`,
  );
  return result;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}
