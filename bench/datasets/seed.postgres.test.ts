import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import {
  markDatabaseDisposable,
  NotDisposableDatabaseError,
} from "../core/guard";
import {
  type BenchDatabase,
  connectionStringForDatabase,
  createBenchSqlClient,
  openBenchDatabase,
} from "../core/postgres";
import { seedDatasets } from "./index";

/**
 * The 1,500 tables live in a second database that seeding drops and creates
 * again. Runs against a real server started from the embedded-postgres
 * binaries; skipped until `pnpm bench:install` has installed them.
 */
describe.skipIf(!isBenchDependencyInstalled("embedded-postgres"))(
  "seeding next to a database the harness did not mark",
  () => {
    let database: BenchDatabase;
    let main: Sql;
    let sibling: Sql;

    beforeAll(async () => {
      database = await openBenchDatabase({ env: {} });
      main = createBenchSqlClient(database.connectionString, { max: 1 });
      await main.unsafe("create database studio_bench_many_tables");
      sibling = createBenchSqlClient(
        connectionStringForDatabase(
          database.connectionString,
          "studio_bench_many_tables",
        ),
        { max: 1 },
      );
      await sibling.unsafe("create table kept (id int)");
      await sibling.unsafe("insert into kept values (1)");
    }, 120_000);

    afterAll(async () => {
      await sibling?.end({ timeout: 5 });
      await main?.end({ timeout: 5 });
      await database?.close();
    });

    it("refuses before writing anything, and leaves that database alone", async () => {
      await expect(
        seedDatasets(database, { scale: 0.01 }),
      ).rejects.toBeInstanceOf(NotDisposableDatabaseError);

      expect(await sibling`select id from kept`).toEqual([{ id: 1 }]);
      expect(
        await main`select nspname from pg_namespace where nspname = 'tpch'`,
      ).toEqual([]);
    }, 120_000);
  },
);

/**
 * The 1,500 tables need `create database`. A role without CREATEDB used to
 * find out only after the main database was seeded, minutes in at scale 1.
 */
describe.skipIf(!isBenchDependencyInstalled("embedded-postgres"))(
  "seeding as a role that cannot create databases",
  () => {
    let database: BenchDatabase;
    let admin: Sql;
    let limited: Sql;
    let limitedUrl: string;

    beforeAll(async () => {
      database = await openBenchDatabase({ env: {} });
      admin = createBenchSqlClient(database.connectionString, { max: 1 });
      await admin.unsafe("create role no_createdb login password 'bench'");
      await admin.unsafe("create database limited_bench owner no_createdb");
      await markDatabaseDisposable(admin, "limited_bench");
      await admin.unsafe("alter role no_createdb createdb");
      await admin.unsafe("create database other_bench owner no_createdb");
      await markDatabaseDisposable(admin, "other_bench");
      await admin.unsafe("create database other_bench_many_tables");
      await markDatabaseDisposable(admin, "other_bench_many_tables");
      await admin.unsafe("alter role no_createdb nocreatedb");

      const url = new URL(
        connectionStringForDatabase(database.connectionString, "limited_bench"),
      );
      url.username = "no_createdb";
      url.password = "bench";
      limitedUrl = url.toString();
      limited = createBenchSqlClient(limitedUrl, { max: 1 });
    }, 120_000);

    afterAll(async () => {
      await limited?.end({ timeout: 5 });
      await admin?.end({ timeout: 5 });
      await database?.close();
    });

    it("refuses before writing anything when the role lacks CREATEDB", async () => {
      await expect(
        seedDatasets(
          { ...database, connectionString: limitedUrl, secrets: ["bench"] },
          { scale: 0.01 },
        ),
      ).rejects.toThrow(
        'The role "no_createdb" cannot create databases, and seeding needs to create "limited_bench_many_tables" for the 1,500 tables. Give it CREATEDB (alter role no_createdb createdb) or use a role that has it.',
      );
      expect(
        await limited`select nspname from pg_namespace where nspname = 'tpch'`,
      ).toEqual([]);
    }, 120_000);

    it("refuses before writing anything when an earlier run's database has another owner", async () => {
      await admin.unsafe("alter role no_createdb createdb");
      const url = new URL(limitedUrl);
      url.pathname = "/other_bench";
      const other = createBenchSqlClient(url.toString(), { max: 1 });

      try {
        await expect(
          seedDatasets(
            {
              ...database,
              connectionString: url.toString(),
              secrets: ["bench"],
            },
            { scale: 0.01 },
          ),
        ).rejects.toThrow(
          'The role "no_createdb" does not own "other_bench_many_tables", left by an earlier run, so seeding cannot drop it. Drop it as its owner, or seed as that role.',
        );
        expect(
          await other`select nspname from pg_namespace where nspname = 'tpch'`,
        ).toEqual([]);
      } finally {
        await other.end({ timeout: 5 });
        await admin.unsafe("alter role no_createdb nocreatedb");
      }
    }, 120_000);
  },
);
