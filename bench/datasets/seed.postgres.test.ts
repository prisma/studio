import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
import { seedTpch } from "./tpch";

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
 * The 1,500 tables need `create database`, and an earlier run's
 * `<name>_many_tables` must be dropped. A role that may do neither used to
 * find out only after the main database was seeded, minutes in at scale 1.
 */
describe.skipIf(!isBenchDependencyInstalled("embedded-postgres"))(
  "seeding as a role that is not a superuser",
  () => {
    let database: BenchDatabase;
    let admin: Sql;
    const clients: Sql[] = [];

    /** A client for `databaseName`, logged in as `role`. */
    function connectAs(role: string, databaseName: string) {
      const url = new URL(
        connectionStringForDatabase(database.connectionString, databaseName),
      );
      url.username = role;
      url.password = "bench";
      const sql = createBenchSqlClient(url.toString(), { max: 1 });
      clients.push(sql);
      return { sql, target: { ...database, connectionString: url.toString() } };
    }

    /** A table seeding would drop, so a refusal must leave it in place. */
    async function addKeptTable(sql: Sql) {
      await sql.unsafe("create table public.rows_5m (kept int)");
      await sql.unsafe("insert into public.rows_5m values (1)");
    }

    beforeAll(async () => {
      database = await openBenchDatabase({ env: {} });
      admin = createBenchSqlClient(database.connectionString, { max: 1 });

      const statements = [
        "create role no_createdb login password 'bench'",
        "create database limited_bench owner no_createdb",
        "create role not_owner login createdb password 'bench'",
        "create database other_bench owner not_owner",
        "create database other_bench_many_tables",
        // A member of the owner without its privileges (NOINHERIT) may not
        // drop the owner's database.
        "create role site_owner nologin",
        "create role member_only login createdb noinherit password 'bench'",
        "grant site_owner to member_only",
        "create database member_bench owner member_only",
        "create database member_bench_many_tables owner site_owner",
        // A role that owns its database, with an earlier run's
        // <name>_many_tables owned by a role it inherits from.
        "create role creator login createdb password 'bench'",
        "grant site_owner to creator",
        "create database creator_bench owner creator",
        "create database creator_bench_many_tables owner site_owner",
        // Owns both databases, but DROP DATABASE ... WITH (FORCE) must also
        // end the other sessions on <name>_many_tables, and a role may not
        // end a superuser's.
        "create role busy login createdb password 'bench'",
        "create database busy_bench owner busy",
        "create database busy_bench_many_tables owner busy",
      ];

      for (const statement of statements) {
        await admin.unsafe(statement);
      }

      for (const name of [
        "limited_bench",
        "other_bench",
        "other_bench_many_tables",
        "member_bench",
        "member_bench_many_tables",
        "creator_bench",
        "creator_bench_many_tables",
        "busy_bench",
        "busy_bench_many_tables",
      ]) {
        await markDatabaseDisposable(admin, name);
      }
    }, 120_000);

    afterAll(async () => {
      for (const sql of clients.splice(0)) {
        await sql.end({ timeout: 5 });
      }
      await admin?.end({ timeout: 5 });
      await database?.close();
    });

    it("refuses before writing anything when the role lacks CREATEDB", async () => {
      const { sql, target } = connectAs("no_createdb", "limited_bench");
      await addKeptTable(sql);

      await expect(seedDatasets(target, { scale: 0.01 })).rejects.toThrow(
        'The role "no_createdb" cannot create databases, and seeding needs to create "limited_bench_many_tables" for the 1,500 tables. Give it CREATEDB (alter role "no_createdb" createdb) or use a role that has it.',
      );
      expect(await sql`select kept from public.rows_5m`).toEqual([{ kept: 1 }]);
    }, 120_000);

    it("refuses before writing anything when another role owns <name>_many_tables", async () => {
      const { sql, target } = connectAs("not_owner", "other_bench");
      await addKeptTable(sql);

      await expect(seedDatasets(target, { scale: 0.01 })).rejects.toThrow(
        'The role "not_owner" does not own "other_bench_many_tables", so seeding cannot drop and re-create it. Drop it as its owner, or seed as a role that owns it.',
      );
      expect(await sql`select kept from public.rows_5m`).toEqual([{ kept: 1 }]);
    }, 120_000);

    it("refuses before writing anything when the role is only a NOINHERIT member of the owner", async () => {
      const { sql, target } = connectAs("member_only", "member_bench");
      await addKeptTable(sql);

      await expect(seedDatasets(target, { scale: 0.01 })).rejects.toThrow(
        'The role "member_only" does not own "member_bench_many_tables", so seeding cannot drop and re-create it.',
      );
      expect(await sql`select kept from public.rows_5m`).toEqual([{ kept: 1 }]);
    }, 120_000);

    it("refuses before writing anything when it may not end another session on <name>_many_tables", async () => {
      const { sql, target } = connectAs("busy", "busy_bench");
      await addKeptTable(sql);
      const superuserSession = createBenchSqlClient(
        connectionStringForDatabase(
          database.connectionString,
          "busy_bench_many_tables",
        ),
        { max: 1 },
      );
      clients.push(superuserSession);
      await superuserSession`select 1`;

      await expect(seedDatasets(target, { scale: 0.01 })).rejects.toThrow(
        'Seeding could not drop "busy_bench_many_tables" to create it again (permission denied to terminate process). Another session is connected to it as a role this one may not disconnect: close that session, or seed as a superuser.',
      );
      expect(await sql`select kept from public.rows_5m`).toEqual([{ kept: 1 }]);
    }, 120_000);

    it("seeds as a role with CREATEDB that owns its database and inherits the owner of <name>_many_tables", async () => {
      const { target } = connectAs("creator", "creator_bench");

      const datasets = await seedDatasets(target, { scale: 0.01 });

      expect(datasets.map((dataset) => dataset.databaseName)).toContain(
        "creator_bench_many_tables",
      );
      expect(
        await admin`
          select pg_get_userbyid(datdba) as owner
          from pg_database where datname = 'creator_bench_many_tables'
        `,
      ).toEqual([{ owner: "creator" }]);
    }, 120_000);
  },
);

describe.skipIf(
  !isBenchDependencyInstalled("embedded-postgres") ||
    !isBenchDependencyInstalled("@duckdb/node-api"),
)(
  "seeding TPC-H from a temporary folder with an apostrophe in its path",
  () => {
    let database: BenchDatabase;
    let sql: Sql;
    let tmp: string;
    const savedTmpdir = process.env.TMPDIR;

    beforeAll(async () => {
      database = await openBenchDatabase({ env: {} });
      sql = createBenchSqlClient(database.connectionString, { max: 1 });
      tmp = await mkdtemp(path.join(os.tmpdir(), "studio-bench-it's-"));
    }, 120_000);

    afterAll(async () => {
      process.env.TMPDIR = savedTmpdir;
      await sql?.end({ timeout: 5 });
      await database?.close();
      await rm(tmp, { force: true, recursive: true });
    });

    it("exports and loads every table", async () => {
      // The CSV export goes in os.tmpdir(), which follows TMPDIR.
      process.env.TMPDIR = tmp;

      const lineitemRows = await seedTpch(sql, 0.01, () => {});

      expect(lineitemRows).toBeGreaterThan(0);
    }, 120_000);
  },
);
