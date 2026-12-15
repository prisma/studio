import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import { NotDisposableDatabaseError } from "../core/guard";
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
