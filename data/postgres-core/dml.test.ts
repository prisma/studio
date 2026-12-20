import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import { formatBytesAsHex } from "../../ui/lib/format-bytes";
import type { Table } from "../adapter";
import type { Executor } from "../executor";
import { createPGLiteExecutor } from "../pglite";
import type { Query } from "../query";
import type { BigIntString } from "../type-utils";
import { mockIntrospect } from "./adapter";
import {
  getDeleteQuery,
  getInsertQuery,
  getSelectQuery,
  getUpdateQuery,
  mockSelectQuery,
} from "./dml";

describe("postgres-core/dml", () => {
  let executor: Executor;
  let introspection: ReturnType<typeof mockIntrospect>;
  let pglite: PGlite;
  let table: Table;

  beforeAll(async () => {
    vi.useFakeTimers({
      now: new Date("2025-01-27T00:56:12.345+02:00"),
    });
    pglite = new PGlite();
    executor = createPGLiteExecutor(pglite);
    introspection = mockIntrospect();
    table = introspection.schemas.public.tables.users;

    await pglite.exec(`
        create schema "zoo";
        create table "zoo"."animals" ("id" serial primary key, "name" text);
        insert into "zoo"."animals" DEFAULT VALUES;
        create table "public"."users" (
          "id" serial primary key,
          "created_at" timestamp default now(),
          "deleted_at" timestamp,
          "role" varchar,
          "name" varchar,
          "name_role" text GENERATED ALWAYS AS (("name" || ' - ' || "role")) STORED
        );
        insert into "public"."users" DEFAULT VALUES;
        insert into "public"."users" ("created_at")
        select now() - interval '1 hour' * generate_series(0, 8);
        create table "public"."composite_pk" (
          "id" uuid default gen_random_uuid(),
          "name" text,
          "created_at" timestamp default now(),
          primary key ("id", "name")
        );
        insert into "public"."composite_pk" ("id", "name") values ('c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b', 'test1'), ('f3d9e2c0-7b3a-4e6f-8c6d-9e2a1b3c4d5e', 'test2'), (default, 'test3');
        create type "public"."search_state" as enum ('new', 'triaged', 'closed');
        create table "public"."search_types" (
          "id" text primary key,
          "str_col" text,
          "dt_col" timestamp,
          "bool_col" boolean,
          "enum_col" "public"."search_state",
          "time_col" time,
          "raw_col" bytea,
          "num_col" integer,
          "json_col" jsonb,
          "arr_col" text[]
        );
        insert into "public"."search_types" (
          "id",
          "str_col",
          "dt_col",
          "bool_col",
          "enum_col",
          "time_col",
          "raw_col",
          "num_col",
          "json_col",
          "arr_col"
        ) values (
          'row_tr',
          'triage target',
          '2025-01-27 10:56:12.345',
          true,
          'triaged',
          '10:56:12',
          '\\\\x7472',
          42,
          '{"status":"triaged"}',
          array['triage','ops']
        );
        create type "public"."studio_role" as enum ('ADMIN', 'MANAGE', 'VISIT');
        create table "public"."enum_array_users" (
          "id" serial primary key,
          "roles" "public"."studio_role"[] not null default array['VISIT']::"public"."studio_role"[]
        );
        insert into "public"."enum_array_users" ("roles")
        values (array['ADMIN', 'VISIT']::"public"."studio_role"[]);
        create table "public"."decimals" (
          "id" serial primary key,
          "price" numeric(30, 6),
          "amount" numeric,
          "visitor_count" bigint
        );
        insert into "public"."decimals" ("price", "amount", "visitor_count") values (0, 0, 0);
    `);
  });

  afterAll(async () => {
    await pglite.close();
  });

  function createSearchTypesTable(): Table {
    return {
      columns: {
        id: {
          datatype: {
            group: "string",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: true,
          name: "id",
          nullable: false,
          pkPosition: 1,
          schema: "public",
          table: "search_types",
        },
        str_col: {
          datatype: {
            group: "string",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "str_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        dt_col: {
          datatype: {
            format: "yyyy-MM-dd HH:mm:ss.SSS",
            group: "datetime",
            isArray: false,
            isNative: true,
            name: "timestamp",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "dt_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        bool_col: {
          datatype: {
            group: "boolean",
            isArray: false,
            isNative: true,
            name: "bool",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "bool_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        enum_col: {
          datatype: {
            group: "enum",
            isArray: false,
            isNative: false,
            name: "search_state",
            options: ["new", "triaged", "closed"],
            schema: "public",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "enum_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        time_col: {
          datatype: {
            format: "HH:mm:ss.SSS",
            group: "time",
            isArray: false,
            isNative: true,
            name: "time",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "time_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        raw_col: {
          datatype: {
            group: "raw",
            isArray: false,
            isNative: true,
            name: "bytea",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "raw_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        num_col: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "int4",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "num_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        json_col: {
          datatype: {
            group: "json",
            isArray: false,
            isNative: true,
            name: "jsonb",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "json_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
        arr_col: {
          datatype: {
            group: "string",
            isArray: true,
            isNative: true,
            name: "text[]",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "arr_col",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "search_types",
        },
      },
      name: "search_types",
      schema: "public",
    };
  }

  function createEnumArrayUsersTable(): Table {
    return {
      columns: {
        id: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "int4",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: "nextval('enum_array_users_id_seq'::regclass)",
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: true,
          isComputed: false,
          isRequired: true,
          name: "id",
          nullable: false,
          pkPosition: 1,
          schema: "public",
          table: "enum_array_users",
        },
        roles: {
          datatype: {
            group: "enum",
            isArray: true,
            isNative: false,
            name: "studio_role[]",
            options: ["ADMIN", "MANAGE", "VISIT"],
            schema: "public",
          },
          defaultValue: `ARRAY['VISIT'::"public"."studio_role"]`,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: true,
          name: "roles",
          nullable: false,
          pkPosition: null,
          schema: "public",
          table: "enum_array_users",
        },
      },
      name: "enum_array_users",
      schema: "public",
    };
  }

  function createDecimalTable(): Table {
    return {
      columns: {
        id: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "int4",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: "nextval('decimals_id_seq'::regclass)",
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: true,
          isComputed: false,
          isRequired: false,
          name: "id",
          nullable: false,
          pkPosition: 1,
          schema: "public",
          table: "decimals",
        },
        price: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "numeric",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "price",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "decimals",
        },
        amount: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "numeric",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "amount",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "decimals",
        },
        visitor_count: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "int8",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "visitor_count",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "decimals",
        },
      },
      name: "decimals",
      schema: "public",
    };
  }

  describe("getSelectQuery", () => {
    it("supports ilike search filters for mixed scalar, enum, json, raw, and array columns", async () => {
      const table = createSearchTypesTable();
      const query = getSelectQuery({
        filter: {
          after: "and",
          filters: [
            {
              after: "or",
              column: "id",
              id: "f-id",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "str_col",
              id: "f-str",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "dt_col",
              id: "f-dt",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "bool_col",
              id: "f-bool",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "enum_col",
              id: "f-enum",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "time_col",
              id: "f-time",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "raw_col",
              id: "f-raw",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "num_col",
              id: "f-num",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "or",
              column: "json_col",
              id: "f-json",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
            {
              after: "and",
              column: "arr_col",
              id: "f-arr",
              kind: "ColumnFilter",
              operator: "ilike",
              value: "%tr%",
            },
          ],
          id: "search-root",
          kind: "FilterGroup",
        },
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      });

      const [error, rows] = await executor.execute(query);

      expect(error).toBeNull();
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "row_tr",
          }),
        ]),
      );
    });

    it("should return a query object", () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            25,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where true limit $1 offset 0",
          "transformations": undefined,
        }
      `);
    });

    // eslint-disable-next-line vitest/expect-expect
    it("should return a query object that holds type information with `ctid`", () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      });

      expectTypeOf(query).toEqualTypeOf<
        Query<{ [x: string]: unknown; __ps_count__: BigIntString }>
      >();
    });

    it("should return a query object that can be executed against a PostgreSQL-compatible database", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      });

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 1,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 2,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T21:56:12.345Z,
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T20:56:12.345Z,
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T19:56:12.345Z,
            "deleted_at": null,
            "id": 5,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T18:56:12.345Z,
            "deleted_at": null,
            "id": 6,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T17:56:12.345Z,
            "deleted_at": null,
            "id": 7,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T16:56:12.345Z,
            "deleted_at": null,
            "id": 8,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T15:56:12.345Z,
            "deleted_at": null,
            "id": 9,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T14:56:12.345Z,
            "deleted_at": null,
            "id": 10,
            "name": null,
            "name_role": null,
            "role": null,
          },
        ]
      `);
    });

    it("should enable querying tables in non-public schemas", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table: {
          columns: {
            id: {
              datatype: {
                group: "raw",
                isArray: false,
                isNative: true,
                name: "int4",
                options: [],
                schema: "pg_catalog",
              },
              defaultValue: null,
              isAutoincrement: false,
              isComputed: false,
              isRequired: true,
              name: "id",
              nullable: false,
              pkPosition: 1,
              schema: "zoo",
              table: "animals",
              fkColumn: null,
              fkSchema: null,
              fkTable: null,
            },
            name: {
              datatype: {
                group: "string",
                isArray: false,
                isNative: true,
                name: "text",
                options: [],
                schema: "pg_catalog",
              },
              defaultValue: null,
              isAutoincrement: false,
              isComputed: false,
              isRequired: false,
              name: "name",
              nullable: true,
              pkPosition: null,
              schema: "zoo",
              table: "animals",
              fkColumn: null,
              fkSchema: null,
              fkTable: null,
            },
          },
          schema: "zoo",
          name: "animals",
        },
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            25,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "zoo"."animals" where true) select "__ps_agg__"."__ps_count__", "id", "name" from "zoo"."animals" inner join "__ps_agg__" on true where true limit $1 offset 0",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "1",
            "id": 1,
            "name": null,
          },
        ]
      `);
    });

    it("should return a query object that translates pagination details correctly", async () => {
      const query = getSelectQuery({
        pageIndex: 1,
        pageSize: 2,
        sortOrder: [],
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            2,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where true limit $1 offset 2",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T21:56:12.345Z,
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T20:56:12.345Z,
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": null,
            "role": null,
          },
        ]
      `);
    });

    it("should return a query object that translates sort order details correctly", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 4,
        sortOrder: [
          { column: "created_at", direction: "desc" },
          { column: "id", direction: "asc" },
        ],
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            4,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where true order by "created_at" desc, cast("id" as numeric) asc limit $1 offset 0",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 1,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 2,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T21:56:12.345Z,
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": 2025-01-26T20:56:12.345Z,
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": null,
            "role": null,
          },
        ]
      `);
    });

    it("orders numeric columns with numeric casting", () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 4,
        sortOrder: [{ column: "id", direction: "asc" }],
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            4,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where true order by cast("id" as numeric) asc limit $1 offset 0",
          "transformations": undefined,
        }
      `);
    });

    it("should return a query object that applies a single filter group with AND condition", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 10,
        sortOrder: [],
        table,
        filter: {
          kind: "FilterGroup",
          filters: [
            {
              kind: "ColumnFilter",
              column: "role",
              operator: "=",
              value: "admin",
              after: "and",
              id: "",
            },
            {
              kind: "ColumnFilter",
              column: "deleted_at",
              operator: "is",
              value: null,
              after: "or",
              id: "",
            },
          ],
          id: "",
          after: "or",
        },
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "admin",
            "admin",
            10,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where ("role" = $1 and "deleted_at" is null)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where ("role" = $2 and "deleted_at" is null) limit $3 offset 0",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();
    });

    it("should return a query object that applies a single filter group with OR condition", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 10,
        sortOrder: [],
        table,
        filter: {
          kind: "FilterGroup",
          filters: [
            {
              kind: "ColumnFilter",
              column: "role",
              operator: "=",
              value: "admin",
              after: "or",
              id: "",
            },
            {
              kind: "ColumnFilter",
              column: "role",
              operator: "=",
              value: "user",
              after: "and",
              id: "",
            },
          ],
          id: "",
          after: "and",
        },
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "admin",
            "user",
            "admin",
            "user",
            10,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where ("role" = $1 or "role" = $2)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where ("role" = $3 or "role" = $4) limit $5 offset 0",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();
    });

    it("should return a query object that applies a raw SQL filter clause", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 10,
        sortOrder: [],
        table,
        filter: {
          kind: "FilterGroup",
          filters: [
            {
              kind: "SqlFilter",
              sql: `WHERE "deleted_at" is null`,
              after: "and",
              id: "",
            },
          ],
          id: "",
          after: "and",
        },
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            10,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where ("deleted_at" is null)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where ("deleted_at" is null) limit $1 offset 0",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();
    });

    it("should return a query object that applies nested filter groups", async () => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 10,
        sortOrder: [],
        table,
        filter: {
          kind: "FilterGroup",
          filters: [
            {
              kind: "FilterGroup",
              filters: [
                {
                  kind: "ColumnFilter",
                  column: "role",
                  operator: "=",
                  value: "1",
                  after: "or",
                  id: "",
                },
                {
                  kind: "ColumnFilter",
                  column: "role",
                  operator: "=",
                  value: "2",
                  after: "and",
                  id: "",
                },
                {
                  kind: "ColumnFilter",
                  column: "role",
                  operator: "=",
                  value: "3",
                  after: "or",
                  id: "",
                },
                {
                  kind: "ColumnFilter",
                  column: "role",
                  operator: "=",
                  value: "4",
                  after: "or",
                  id: "",
                },
              ],
              id: "",
              after: "and",
            },
            {
              kind: "ColumnFilter",
              column: "deleted_at",
              operator: "is",
              value: null,
              after: "and",
              id: "",
            },
          ],
          id: "",
          after: "and",
        },
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "1",
            "2",
            "3",
            "4",
            "1",
            "2",
            "3",
            "4",
            10,
          ],
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "public"."users" where (("role" = $1 or ("role" = $2 and "role" = $3) or "role" = $4) and "deleted_at" is null)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "public"."users" inner join "__ps_agg__" on true where (("role" = $5 or ("role" = $6 and "role" = $7) or "role" = $8) and "deleted_at" is null) limit $9 offset 0",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();
    });
  });

  describe("getInsertQuery", () => {
    let query: ReturnType<typeof getInsertQuery>;

    beforeAll(() => {
      query = getInsertQuery({
        table,
        rows: [{ created_at: new Date("2025-01-26T21:56:12.345Z") }],
      });
    });

    it("should return a query object", () => {
      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            2025-01-26T21:56:12.345Z,
            1000,
          ],
          "sql": "insert into "public"."users" ("created_at") values ($1) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(floor(extract(epoch from now()) * $2) as text) as "__ps_inserted_at__"",
          "transformations": undefined,
        }
      `);
    });

    // eslint-disable-next-line vitest/expect-expect
    it("should return a query object that holds basic type information", () => {
      expectTypeOf(query).toEqualTypeOf<
        Query<{ [x: string]: unknown } & { __ps_inserted_at__: BigIntString }>
      >();
    });

    it("should return a query object that can be executed against a PostgreSQL-compatible database", async () => {
      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_inserted_at__": "1737932172345",
            "created_at": 2025-01-26T21:56:12.345Z,
            "deleted_at": null,
            "id": 11,
            "name": null,
            "name_role": null,
            "role": null,
          },
        ]
      `);
    });

    it("should handle empty rows gracefully", async () => {
      const query = getInsertQuery({
        table,
        rows: [{}, { name: "John Doe" }],
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "John Doe",
            1000,
          ],
          "sql": "insert into "public"."users" ("id", "name") values (default, default), (default, $1) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(floor(extract(epoch from now()) * $2) as text) as "__ps_inserted_at__"",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_inserted_at__": "1737932172345",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 12,
            "name": null,
            "name_role": null,
            "role": null,
          },
          {
            "__ps_inserted_at__": "1737932172345",
            "created_at": 2025-01-26T22:56:12.345Z,
            "deleted_at": null,
            "id": 13,
            "name": "John Doe",
            "name_role": null,
            "role": null,
          },
        ]
      `);
    });

    it("persists precise numeric text inserts without rounding them through a 64-bit float", async () => {
      const table = createDecimalTable();
      const query = getInsertQuery({
        rows: [
          {
            price: "12345678901234.123456",
            amount: "0.1234567890123456789",
          },
        ],
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "12345678901234.123456",
            "0.1234567890123456789",
            1000,
          ],
          "sql": "insert into "public"."decimals" ("price", "amount") values ($1, $2) returning "id", "price", "amount", "visitor_count", cast(floor(extract(epoch from now()) * $3) as text) as "__ps_inserted_at__"",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toHaveLength(1);

      const persisted = await pglite.query<{
        amount: string;
        price: string;
      }>(
        `
          select "price"::text as "price", "amount"::text as "amount"
          from "public"."decimals"
          where "id" = $1
        `,
        [Number(results![0]!.id)],
      );

      // the staged text is stored as-is (subject only to the column's own
      // scale) instead of being rounded through a 64-bit float, which cannot
      // represent most decimals beyond ~15-17 significant digits (PRS-1211)
      expect(persisted.rows).toEqual([
        {
          price: "12345678901234.123456",
          amount: "0.1234567890123456789",
        },
      ]);
    });
  });

  describe("getUpdateQuery", () => {
    let query: ReturnType<typeof getUpdateQuery>;

    beforeAll(() => {
      query = getUpdateQuery({
        changes: { deleted_at: "2025-01-26T21:56:12.345Z" } satisfies Partial<
          Record<keyof ReturnType<typeof mockSelectQuery>[0], unknown>
        >,
        row: mockSelectQuery()[0],
        table,
      });
    });

    it("should return a query object", () => {
      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "2025-01-26T21:56:12.345Z",
            1,
            1000,
          ],
          "sql": "update "public"."users" set "deleted_at" = $1 where "id" = $2 returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(floor(extract(epoch from now()) * $3) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);
    });

    // eslint-disable-next-line vitest/expect-expect
    it("should return a query object that holds type information with `ctid`", () => {
      expectTypeOf(query).toEqualTypeOf<
        Query<{ [x: string]: unknown; __ps_updated_at__: BigIntString }>
      >();
    });

    it("should return a query object that can be executed against a PostgreSQL-compatible database", async () => {
      const [, users] = await executor.execute(
        getSelectQuery({ pageIndex: 0, pageSize: 1, sortOrder: [], table }),
      );

      const [user] = users!;

      const query = getUpdateQuery({
        changes: { deleted_at: "2025-01-26T21:56:12.345Z" } satisfies Partial<
          Record<keyof ReturnType<typeof mockSelectQuery>[0], unknown>
        >,
        row: user!,
        table,
      });

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();

      const { __ps_count__, ...userWithoutCount } = user!;

      expect(results).toStrictEqual([
        {
          ...userWithoutCount,
          deleted_at: new Date("2025-01-26T21:56:12.345Z"),
          __ps_updated_at__: "1737932172345",
        },
      ]);
    });

    it("supports PostgreSQL text array updates when parameters are inlined", async () => {
      const table = createSearchTypesTable();
      const query = getUpdateQuery(
        {
          changes: { arr_col: ["tag1", "tag2", "tag3"] },
          row: { id: "row_tr" },
          table,
        },
        { noParameters: true },
      );

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [],
          "sql": "update "public"."search_types" set "arr_col" = cast(array['tag1', 'tag2', 'tag3'] as text[]) where "id" = 'row_tr' returning "id", "str_col", "dt_col", "bool_col", "enum_col", "time_col", "raw_col", "num_col", "json_col", "arr_col", cast(floor(extract(epoch from now()) * 1000) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{ arr_col: string }>(`
        select "arr_col"::text as "arr_col"
        from "public"."search_types"
        where "id" = 'row_tr'
      `);

      expect(persisted.rows).toEqual([{ arr_col: "{tag1,tag2,tag3}" }]);
    });

    it("supports PostgreSQL text array inserts when parameters are inlined", async () => {
      const table = createSearchTypesTable();
      const query = getInsertQuery(
        {
          rows: [
            {
              arr_col: ["tag1", "tag2", "tag3"],
              id: "row_insert_inline_arr",
            },
          ],
          table,
        },
        { noParameters: true },
      );

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [],
          "sql": "insert into "public"."search_types" ("arr_col", "id") values (cast(array['tag1', 'tag2', 'tag3'] as text[]), 'row_insert_inline_arr') returning "id", "str_col", "dt_col", "bool_col", "enum_col", "time_col", "raw_col", "num_col", "json_col", "arr_col", cast(floor(extract(epoch from now()) * 1000) as text) as "__ps_inserted_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{ arr_col: string }>(`
        select "arr_col"::text as "arr_col"
        from "public"."search_types"
        where "id" = 'row_insert_inline_arr'
      `);

      expect(persisted.rows).toEqual([{ arr_col: "{tag1,tag2,tag3}" }]);
    });

    it("supports PostgreSQL enum array updates with array values", async () => {
      const table = createEnumArrayUsersTable();
      const query = getUpdateQuery({
        changes: { roles: ["ADMIN", "MANAGE"] },
        row: { id: 1 },
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "ADMIN",
            "MANAGE",
            1,
            1000,
          ],
          "sql": "update "public"."enum_array_users" set "roles" = cast(array[$1, $2] as "public"."studio_role"[]) where "id" = $3 returning "id", "roles", cast(floor(extract(epoch from now()) * $4) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{ roles: string }>(`
        select "roles"::text as "roles"
        from "public"."enum_array_users"
        where "id" = 1
      `);

      expect(persisted.rows).toEqual([{ roles: "{ADMIN,MANAGE}" }]);
    });

    it("supports PostgreSQL enum array updates with array values when parameters are inlined", async () => {
      const table = createEnumArrayUsersTable();
      const query = getUpdateQuery(
        {
          changes: { roles: ["ADMIN", "VISIT"] },
          row: { id: 1 },
          table,
        },
        { noParameters: true },
      );

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [],
          "sql": "update "public"."enum_array_users" set "roles" = cast(array['ADMIN', 'VISIT'] as "public"."studio_role"[]) where "id" = 1 returning "id", "roles", cast(floor(extract(epoch from now()) * 1000) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{ roles: string }>(`
        select "roles"::text as "roles"
        from "public"."enum_array_users"
        where "id" = 1
      `);

      expect(persisted.rows).toEqual([{ roles: "{ADMIN,VISIT}" }]);
    });

    it("casts PostgreSQL enum arrays with the array suffix outside the quoted user-defined type name", async () => {
      const table = createEnumArrayUsersTable();
      const query = getUpdateQuery({
        changes: { roles: "{ADMIN,MANAGE}" },
        row: { id: 1 },
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "{ADMIN,MANAGE}",
            1,
            1000,
          ],
          "sql": "update "public"."enum_array_users" set "roles" = cast($1 as "public"."studio_role"[]) where "id" = $2 returning "id", "roles", cast(floor(extract(epoch from now()) * $3) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{ roles: string }>(`
        select "roles"::text as "roles"
        from "public"."enum_array_users"
        where "id" = 1
      `);

      expect(persisted.rows).toEqual([{ roles: "{ADMIN,MANAGE}" }]);
    });

    it("persists precise numeric text updates without rounding them through a 64-bit float", async () => {
      const table = createDecimalTable();
      const query = getUpdateQuery({
        changes: {
          price: "12345678901234.123456",
          amount: "12345678901234567890.123456789",
          visitor_count: "9007199254740993",
        },
        row: { id: 1 },
        table,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "12345678901234.123456",
            "12345678901234567890.123456789",
            "9007199254740993",
            1,
            1000,
          ],
          "sql": "update "public"."decimals" set "price" = $1, "amount" = $2, "visitor_count" = $3 where "id" = $4 returning "id", "price", "amount", "visitor_count", cast(floor(extract(epoch from now()) * $5) as text) as "__ps_updated_at__"",
          "transformations": undefined,
        }
      `);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();

      const persisted = await pglite.query<{
        amount: string;
        price: string;
        visitor_count: string;
      }>(`
        select "price"::text as "price", "amount"::text as "amount", "visitor_count"::text as "visitor_count"
        from "public"."decimals"
        where "id" = 1
      `);

      // the staged text is stored as-is (subject only to the column's own
      // scale) instead of being rounded through a 64-bit float, which cannot
      // represent most decimals beyond ~15-17 significant digits or integers
      // above 2^53 (PRS-1210, PRS-1211)
      expect(persisted.rows).toEqual([
        {
          price: "12345678901234.123456",
          amount: "12345678901234567890.123456789",
          visitor_count: "9007199254740993",
        },
      ]);
    });

    it("still sets an undefined change to the column default (insert-only omission, PRS-1370)", () => {
      const tableWithDefault: Table = {
        ...table,
        columns: {
          ...table.columns,
          name: { ...table.columns.name!, defaultValue: "'hello'::text" },
        },
      };

      const query = getUpdateQuery({
        changes: { name: undefined, role: "admin" },
        row: mockSelectQuery()[0],
        table: tableWithDefault,
      });

      expect(query.sql).toContain(`set "name" = default, "role" = $1`);
    });
  });

  describe("getDeleteQuery", () => {
    let query: ReturnType<typeof getDeleteQuery>;
    let rows: Record<string, unknown>[];

    beforeAll(async () => {
      const insertQuery = {
        parameters: [
          new Date("2025-01-26T21:56:12.345Z"),
          new Date("2025-01-26T21:56:12.346Z"),
        ],
        sql: `
          insert into "public"."users" ("created_at")
          values ($1), ($2)
          returning "id", "created_at", "deleted_at", "role", "name"`,
        transformations: undefined,
      } as Query<Record<string, unknown>>;

      const [, rowsToDelete] = await executor.execute(insertQuery);

      rows = rowsToDelete!;

      query = getDeleteQuery({ rows, table });
    });

    it("should return a query object: simple primary key, multiple rows", () => {
      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            14,
            15,
            1000,
          ],
          "sql": "delete from "public"."users" where "id" in ($1, $2) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(floor(extract(epoch from now()) * $3) as text) as "__ps_deleted_at__"",
          "transformations": undefined,
        }
      `);
    });

    // eslint-disable-next-line vitest/expect-expect
    it("should return a query object that holds type information", () => {
      expectTypeOf(query).toEqualTypeOf<
        Query<{ [x: string]: unknown; __ps_deleted_at__: BigIntString }>
      >();
    });

    it("should delete the row from the database", async () => {
      const [error] = await executor.execute(query);

      expect(error).toBeNull();
    });

    it("should return a query object: simple primary key, single row", () => {
      const query = getDeleteQuery({ rows: rows.slice(0, 1), table });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            14,
            1000,
          ],
          "sql": "delete from "public"."users" where "id" = $1 returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(floor(extract(epoch from now()) * $2) as text) as "__ps_deleted_at__"",
          "transformations": undefined,
        }
      `);
    });

    it("should return a query object: composite primary key, single row", () => {
      const query = getDeleteQuery({
        rows: [
          {
            id: "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            name: "test1",
            created_at: new Date("2025-01-26T21:56:12.345Z"),
          },
        ],
        table: introspection.schemas.public.tables.composite_pk,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            "test1",
            1000,
          ],
          "sql": "delete from "public"."composite_pk" where ("id", "name") = ($1, $2) returning "id", "name", "created_at", cast(floor(extract(epoch from now()) * $3) as text) as "__ps_deleted_at__"",
          "transformations": undefined,
        }
      `);
    });

    it("should return a query object: composite primary key, multiple rows", () => {
      const query = getDeleteQuery({
        rows: [
          {
            id: "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            name: "test1",
            created_at: new Date("2025-01-26T21:56:12.345Z"),
          },
          {
            id: "f3d9e2c0-7b3a-4e6f-8c6d-9e2a1b3c4d5e",
            name: "test2",
            created_at: new Date("2025-01-26T21:56:12.345Z"),
          },
        ],
        table: introspection.schemas.public.tables.composite_pk,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            "test1",
            "f3d9e2c0-7b3a-4e6f-8c6d-9e2a1b3c4d5e",
            "test2",
            1000,
          ],
          "sql": "delete from "public"."composite_pk" where ("id", "name") in (($1, $2), ($3, $4)) returning "id", "name", "created_at", cast(floor(extract(epoch from now()) * $5) as text) as "__ps_deleted_at__"",
          "transformations": undefined,
        }
      `);
    });
  });
  describe("bytes columns", () => {
    const bytesTable: Table = {
      columns: {
        id: {
          datatype: {
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "int4",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: true,
          name: "id",
          nullable: false,
          pkPosition: 1,
          schema: "public",
          table: "bytes_files",
        },
        payload: {
          datatype: {
            group: "string",
            isArray: false,
            isNative: true,
            name: "bytea",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "payload",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "bytes_files",
        },
        label: {
          datatype: {
            group: "string",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "pg_catalog",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "label",
          nullable: true,
          pkPosition: null,
          schema: "public",
          table: "bytes_files",
        },
      },
      name: "bytes_files",
      schema: "public",
    };

    beforeAll(async () => {
      await pglite.exec(`
        create table "public"."bytes_files" ("id" int primary key, "payload" bytea, "label" text);
        insert into "public"."bytes_files" values
          (1, '\\x48656c6c6f'::bytea, 'a'), (2, '\\x'::bytea, 'b'), (3, null, 'c');
      `);
    });

    async function readPayloadHex(): Promise<(string | null)[]> {
      return (
        await pglite.query<{ hex: string | null }>(
          `select encode("payload", 'hex') as "hex" from "public"."bytes_files" order by "id"`,
        )
      ).rows.map((row) => row.hex);
    }

    // Rows as the grid receives them: through the BFF's JSON serialisation.
    async function selectGridRows(): Promise<Record<string, unknown>[]> {
      const [error, rows] = await executor.execute(
        getSelectQuery({
          pageIndex: 0,
          pageSize: 10,
          sortOrder: [{ column: "id", direction: "asc" }],
          table: bytesTable,
        }),
      );

      expect(error).toBeNull();

      return JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[];
    }

    it("reaches the grid as values that format as hex", async () => {
      const rows = await selectGridRows();
      const { datatype } = bytesTable.columns.payload!;

      expect(
        rows.map((row) => formatBytesAsHex(row.payload, datatype)),
      ).toEqual(["\\x48656c6c6f", "\\x", null]);
      expect(rows[2]?.payload).toBeNull();
    });

    it("leaves bytes untouched when another column of the row is edited", async () => {
      const before = await readPayloadHex();
      const [row] = await selectGridRows();
      const query = getUpdateQuery({
        changes: { label: "renamed" },
        row: row!,
        table: bytesTable,
      });
      const [setClause] = query.sql.split(" where ");

      expect(setClause).not.toContain("payload");
      expect(
        query.parameters.some(
          (parameter) => typeof parameter === "object" && parameter !== null,
        ),
      ).toBe(false);

      const [error] = await executor.execute(query);

      expect(error).toBeNull();
      expect(await readPayloadHex()).toEqual(before);
      expect(before).toEqual(["48656c6c6f", "", null]);
    });

    // PRS-1463: the cell editor stages bytes as the JSON of a Node Buffer,
    // the shape the grid receives them in. They must reach the column as
    // exactly those bytes, never as the text of the JSON.
    describe("writing edited bytes", () => {
      const editedBytes = {
        data: [0x00, 0x01, 0x27, 0x5c, 0x80, 0xff],
        type: "Buffer",
      };

      afterEach(async () => {
        await pglite.exec(`
          delete from "public"."bytes_files";
          insert into "public"."bytes_files" values
            (1, '\\x48656c6c6f'::bytea, 'a'), (2, '\\x'::bytea, 'b'), (3, null, 'c');
        `);
      });

      it("writes the bytes an edit stages, exactly", async () => {
        const [row] = await selectGridRows();
        const query = getUpdateQuery({
          changes: { payload: editedBytes },
          row: row!,
          table: bytesTable,
        });

        // Parameters cross the BFF as JSON, so the bytes travel as text.
        expect(
          query.parameters.every(
            (parameter) => typeof parameter !== "object" || parameter === null,
          ),
        ).toBe(true);

        const [error] = await executor.execute(query);

        expect(error).toBeNull();
        expect(await readPayloadHex()).toEqual(["0001275c80ff", "", null]);
      });

      it("writes no bytes as an empty value, not NULL", async () => {
        const rows = await selectGridRows();
        const [error] = await executor.execute(
          getUpdateQuery({
            changes: { payload: { data: [], type: "Buffer" } },
            row: rows[2]!,
            table: bytesTable,
          }),
        );

        expect(error).toBeNull();
        expect(await readPayloadHex()).toEqual(["48656c6c6f", "", ""]);
      });

      it("writes back a value exactly as the grid received it", async () => {
        const rows = await selectGridRows();
        const [error] = await executor.execute(
          getUpdateQuery({
            changes: { payload: rows[0]!.payload },
            row: rows[1]!,
            table: bytesTable,
          }),
        );

        expect(error).toBeNull();
        expect(await readPayloadHex()).toEqual([
          "48656c6c6f",
          "48656c6c6f",
          null,
        ]);
      });

      it("writes the bytes of an inserted row", async () => {
        const [error] = await executor.execute(
          getInsertQuery({
            rows: [{ id: 4, label: "d", payload: editedBytes }],
            table: bytesTable,
          }),
        );

        expect(error).toBeNull();
        expect(await readPayloadHex()).toEqual([
          "48656c6c6f",
          "",
          null,
          "0001275c80ff",
        ]);
      });

      it("writes a Buffer-shaped object in a JSON column as JSON", () => {
        const query = getUpdateQuery({
          changes: { payload: editedBytes },
          row: { id: 1 },
          table: {
            ...bytesTable,
            columns: {
              ...bytesTable.columns,
              payload: {
                ...bytesTable.columns.payload!,
                datatype: {
                  ...bytesTable.columns.payload!.datatype,
                  group: "json",
                  name: "jsonb",
                },
              },
            },
          },
        });

        expect(query.sql).not.toContain("decode");
        expect(query.parameters).toContainEqual(editedBytes);
      });
    });
  });
});
