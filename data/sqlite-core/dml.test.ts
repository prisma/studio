import { DatabaseSync } from "node:sqlite";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import { formatBytesAsHex } from "../../ui/lib/format-bytes";
import type { Column, Table } from "../adapter";
import type { Executor } from "../executor";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { asQuery, type Query } from "../query";
import type { BigIntString } from "../type-utils";
import { createSQLiteAdapter, mockIntrospect } from "./adapter";
import {
  getDeleteQuery,
  getInsertQuery,
  getSelectQuery,
  getUpdateQuery,
  mockSelectQuery,
} from "./dml";

describe("sqlite-core/dml", () => {
  let database: DatabaseSync;
  let executor: Executor;
  let introspection: ReturnType<typeof mockIntrospect>;
  let table: Table;

  function createSearchTypesTable(): Table {
    return {
      columns: {
        id: {
          datatype: {
            affinity: "INTEGER",
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "integer",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: true,
          isComputed: false,
          isRequired: false,
          name: "id",
          nullable: false,
          pkPosition: 1,
          schema: "main",
          table: "search_types",
        },
        name: {
          datatype: {
            affinity: "TEXT",
            group: "string",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "name",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        title: {
          datatype: {
            affinity: "TEXT",
            group: "string",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "title",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        state: {
          datatype: {
            affinity: "TEXT",
            group: "enum",
            isArray: false,
            isNative: false,
            name: "state",
            options: ["new", "triaged", "closed"],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "state",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        score: {
          datatype: {
            affinity: "INTEGER",
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "integer",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "score",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        joined_at: {
          datatype: {
            format: "YYYY-MM-DD HH:mm:ss.SSS",
            group: "datetime",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "joined_at",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        starts_at: {
          datatype: {
            format: "HH:mm:ss.SSS",
            group: "time",
            isArray: false,
            isNative: true,
            name: "text",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "starts_at",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        profile: {
          datatype: {
            affinity: "TEXT",
            group: "json",
            isArray: false,
            isNative: true,
            name: "json",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "profile",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
        payload_blob: {
          datatype: {
            affinity: "BLOB",
            group: "raw",
            isArray: false,
            isNative: true,
            name: "blob",
            options: [],
            schema: "main",
          },
          defaultValue: null,
          fkColumn: null,
          fkSchema: null,
          fkTable: null,
          isAutoincrement: false,
          isComputed: false,
          isRequired: false,
          name: "payload_blob",
          nullable: true,
          pkPosition: null,
          schema: "main",
          table: "search_types",
        },
      },
      name: "search_types",
      schema: "main",
    };
  }

  beforeAll(() => {
    const now = new Date("2025-01-27T00:56:12.345+02:00");

    vi.useFakeTimers({ now });
    database = new DatabaseSync(":memory:");
    executor = createNodeSQLiteExecutor(database);
    introspection = mockIntrospect();
    table = introspection.schemas.main.tables.users;

    const getTimestamp = (date: Date) =>
      `'${date.toISOString().replace("T", " ").replace("Z", "")}'`;

    database.exec(`
        create table "animals" ("id" integer primary key, "name" text);
        insert into "animals" DEFAULT VALUES;
        create table "users" (
          "id" integer primary key,
          "created_at" timestamp default ${getTimestamp(now)},
          "deleted_at" timestamp,
          "role" varchar,
          "name" varchar,
          "name_role" text GENERATED ALWAYS AS (printf('%s_%s', "name", "role")) VIRTUAL
        );
        insert into "users" default values;
        insert into "users" ("created_at") values (${new Array(9)
          .fill(null)
          .map((_, index) =>
            getTimestamp(new Date(now.getTime() - index * 60 * 60 * 1_000)),
          )
          .join("), (")});
        create table "composite_pk" (
          "id" text,
          "name" text,
          "created_at" timestamp default ${getTimestamp(now)},
          primary key ("id", "name")
        );
        insert into "composite_pk" ("id", "name") values ('c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b', 'test1'), ('f3d9e2c0-7b3a-4e6f-8c6d-9e2a1b3c4d5e', 'test2'), (null, 'test3');
        create table "search_types" (
          "id" integer primary key,
          "name" text,
          "title" text,
          "state" text,
          "score" integer,
          "joined_at" text,
          "starts_at" text,
          "profile" text,
          "payload_blob" blob
        );
        insert into "search_types" (
          "name",
          "title",
          "state",
          "score",
          "joined_at",
          "starts_at",
          "profile",
          "payload_blob"
        ) values
          (
            'Tristan Ops',
            'Staff Engineer',
            'triaged',
            42,
            '2025-01-27T10:56:12.000Z',
            '10:56:12',
            '{"role":"triager"}',
            x'747269'
          ),
          (
            'Sam Rivera',
            'Developer',
            'new',
            7,
            '2025-01-28T08:00:00.000Z',
            '08:00:00',
            '{"role":"dev"}',
            x'73616d'
          );
    `);
  });

  afterAll(() => {
    database.close();
  });

  describe("getSelectQuery", () => {
    it("builds and executes full-table search predicates for sqlite", async () => {
      const searchTypesTable = createSearchTypesTable();
      const query = getSelectQuery({
        filter: {
          after: "and",
          filters: [],
          id: "root",
          kind: "FilterGroup",
        },
        fullTableSearchTerm: "tri",
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table: searchTypesTable,
      });

      expect(query.sql).toContain('lower(cast("name" as text)) like ?');
      expect(query.sql).toContain('lower(cast("title" as text)) like ?');
      expect(query.sql).toContain('lower(cast("state" as text)) like ?');
      expect(query.sql).not.toContain(
        'lower(cast("payload_blob" as text)) like ?',
      );

      const [error, rows] = await executor.execute(query);

      expect(error).toBeNull();
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "Tristan Ops",
          }),
        ]),
      );
    });

    it("supports typed full-table search predicates in sqlite", async () => {
      const searchTypesTable = createSearchTypesTable();
      const cases = [
        { term: "42", expectedName: "Tristan Ops" },
        { term: "2025-01-27", expectedName: "Tristan Ops" },
        { term: "2025-01-27T10", expectedName: "Tristan Ops" },
        { term: "2025-01-27 10:56", expectedName: "Tristan Ops" },
        { term: "10:56:12", expectedName: "Tristan Ops" },
        { term: "08", expectedName: "Sam Rivera" },
      ];

      for (const testCase of cases) {
        const query = getSelectQuery({
          filter: {
            after: "and",
            filters: [],
            id: "root",
            kind: "FilterGroup",
          },
          fullTableSearchTerm: testCase.term,
          pageIndex: 0,
          pageSize: 25,
          sortOrder: [],
          table: searchTypesTable,
        });

        const [error, rows] = await executor.execute(query);

        expect(error).toBeNull();
        expect(rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: testCase.expectedName,
            }),
          ]),
        );
      }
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where true limit ? offset 0",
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

    it("should return a query object that can be executed against a SQLite-compatible database", async () => {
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
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 1,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 2,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 21:56:12.345",
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 20:56:12.345",
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 19:56:12.345",
            "deleted_at": null,
            "id": 5,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 18:56:12.345",
            "deleted_at": null,
            "id": 6,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 17:56:12.345",
            "deleted_at": null,
            "id": 7,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 16:56:12.345",
            "deleted_at": null,
            "id": 8,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 15:56:12.345",
            "deleted_at": null,
            "id": 9,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 14:56:12.345",
            "deleted_at": null,
            "id": 10,
            "name": null,
            "name_role": "_",
            "role": null,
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where true limit ? offset 2",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 21:56:12.345",
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 20:56:12.345",
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": "_",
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where true) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where true order by "created_at" desc, "id" asc limit ? offset 0",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(results).toMatchInlineSnapshot(`
        [
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 1,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 2,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 21:56:12.345",
            "deleted_at": null,
            "id": 3,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_count__": "10",
            "created_at": "2025-01-26 20:56:12.345",
            "deleted_at": null,
            "id": 4,
            "name": null,
            "name_role": "_",
            "role": null,
          },
        ]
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where ("role" = ? and "deleted_at" is null)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where ("role" = ? and "deleted_at" is null) limit ? offset 0",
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where ("role" = ? or "role" = ?)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where ("role" = ? or "role" = ?) limit ? offset 0",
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
          "sql": "with "__ps_agg__" as (select cast(coalesce(count(*), 0) as text) as "__ps_count__" from "users" where (("role" = ? or ("role" = ? and "role" = ?) or "role" = ?) and "deleted_at" is null)) select "__ps_agg__"."__ps_count__", "id", "created_at", "deleted_at", "role", "name", "name_role" from "users" inner join "__ps_agg__" on true where (("role" = ? or ("role" = ? and "role" = ?) or "role" = ?) and "deleted_at" is null) limit ? offset 0",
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
          ],
          "sql": "insert into "users" ("created_at") values (?) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_inserted_at__"",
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

    it("should return a query object that can be executed against a SQLite-compatible database", async () => {
      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(
        results?.map((result) => {
          const { __ps_inserted_at__, ...rest } = result;

          expect(__ps_inserted_at__).toMatch(/^\d{13}$/);

          return rest;
        }),
      ).toMatchInlineSnapshot(`
        [
          {
            "created_at": null,
            "deleted_at": null,
            "id": 11,
            "name": null,
            "name_role": "_",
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
          ],
          "sql": "insert into "users" ("id", "name") values (null, null), (null, ?) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_inserted_at__"",
          "transformations": undefined,
        }
      `);

      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(
        results?.map((result) => {
          const { __ps_inserted_at__, ...rest } = result;

          expect(__ps_inserted_at__).toMatch(/^\d{13}$/);

          return rest;
        }),
      ).toMatchInlineSnapshot(`
        [
          {
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 12,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "created_at": "2025-01-26 22:56:12.345",
            "deleted_at": null,
            "id": 13,
            "name": "John Doe",
            "name_role": "John Doe_",
            "role": null,
          },
        ]
      `);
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
          ],
          "sql": "update "users" set "deleted_at" = ? where "id" = ? returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_updated_at__"",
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

    it("should return a query object that can be executed against a SQLite-compatible database", async () => {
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

      const { __ps_count__, __ps_updated_at__, ...userWithoutCount } = user!;

      expect(
        results?.map((result) => {
          const { __ps_updated_at__, ...rest } = result;

          expect(__ps_updated_at__).toMatch(/^\d{13}$/);

          return rest;
        }),
      ).toStrictEqual([
        {
          ...userWithoutCount,
          deleted_at: "2025-01-26T21:56:12.345Z",
        },
      ]);
    });
  });

  describe("getDeleteQuery", () => {
    let rows: Record<string, unknown>[];
    let query: ReturnType<typeof getDeleteQuery>;

    beforeAll(async () => {
      const insertQuery = asQuery<Record<string, unknown>>({
        parameters: ["2025-01-26 21:56:12.345", "2025-01-26 21:56:12.346"],
        sql: `
          insert into "users" ("created_at")
          values (?), (?)
          returning "id", "created_at", "deleted_at", "role", "name"`,
        transformations: undefined,
      });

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
          ],
          "sql": "delete from "users" where "id" in (?, ?) returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_deleted_at__"",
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
      const [error, results] = await executor.execute(query);

      expect(error).toBeNull();
      expect(
        results?.map((item) => {
          expect(item.__ps_deleted_at__).toMatch(/^\d{13}$/);

          return { ...item, __ps_deleted_at__: Date.now().toString() };
        }),
      ).toMatchInlineSnapshot(`
        [
          {
            "__ps_deleted_at__": "1737932172345",
            "created_at": "2025-01-26 21:56:12.345",
            "deleted_at": null,
            "id": 14,
            "name": null,
            "name_role": "_",
            "role": null,
          },
          {
            "__ps_deleted_at__": "1737932172345",
            "created_at": "2025-01-26 21:56:12.346",
            "deleted_at": null,
            "id": 15,
            "name": null,
            "name_role": "_",
            "role": null,
          },
        ]
      `);
    });

    it("should return a query object: simple primary key, single row", () => {
      const query = getDeleteQuery({ rows: rows.slice(0, 1), table });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            14,
          ],
          "sql": "delete from "users" where "id" = ? returning "id", "created_at", "deleted_at", "role", "name", "name_role", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_deleted_at__"",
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
        table: introspection.schemas.main.tables.composite_pk,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            "test1",
          ],
          "sql": "delete from "composite_pk" where ("id", "name") = (?, ?) returning "id", "name", "created_at", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_deleted_at__"",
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
        table: introspection.schemas.main.tables.composite_pk,
      });

      expect(query).toMatchInlineSnapshot(`
        {
          "parameters": [
            "c7a7b8a0-5b5f-4f7e-8c7c-3e6e6b0d8a1b",
            "test1",
            "f3d9e2c0-7b3a-4e6f-8c6d-9e2a1b3c4d5e",
            "test2",
          ],
          "sql": "delete from "composite_pk" where ("id", "name") in ((?, ?), (?, ?)) returning "id", "name", "created_at", cast(cast((julianday('now') - 2440587.5) * 86400000.0 as integer) as text) as "__ps_deleted_at__"",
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
            affinity: "INTEGER",
            group: "numeric",
            isArray: false,
            isNative: true,
            name: "INTEGER",
            options: [],
            schema: "main",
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
          schema: "main",
          table: "bytes_files",
        },
        payload: {
          datatype: {
            affinity: "BLOB",
            group: "raw",
            isArray: false,
            isNative: true,
            name: "BLOB",
            options: [],
            schema: "main",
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
          schema: "main",
          table: "bytes_files",
        },
        label: {
          datatype: {
            affinity: "TEXT",
            group: "string",
            isArray: false,
            isNative: true,
            name: "TEXT",
            options: [],
            schema: "main",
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
          schema: "main",
          table: "bytes_files",
        },
      },
      name: "bytes_files",
      schema: "main",
    };

    beforeAll(() => {
      database.exec(`
        create table "bytes_files" ("id" INTEGER primary key, "payload" BLOB, "label" TEXT);
        insert into "bytes_files" values
          (1, X'48656C6C6F', 'a'), (2, X'', 'b'), (3, null, 'c');
      `);
    });

    function readPayloadHex(): (string | null)[] {
      return (
        database
          .prepare(
            `select case when "payload" is null then null else lower(hex("payload")) end as "hex" from "bytes_files" order by "id"`,
          )
          .all() as { hex: string | null }[]
      ).map((row) => row.hex);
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
      const before = readPayloadHex();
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
      expect(readPayloadHex()).toEqual(before);
      expect(before).toEqual(["48656c6c6f", "", null]);
    });
  });
});

describe("insert row defaults", () => {
  let database: DatabaseSync;
  let executor: Executor;
  let weights: Table;
  let notes: Table;

  beforeAll(() => {
    database = new DatabaseSync(":memory:");
    executor = createNodeSQLiteExecutor(database);

    database.exec(`
      create table "weights" (
        "id" text primary key not null,
        "weight" integer not null default 0,
        "bio" text default 'unknown',
        "name" text not null
      );

      create table "notes" (
        "created_at" text default CURRENT_TIMESTAMP,
        "id" integer primary key
      );

      create table "null_default" (
        "note" text default null
      );

      create table "string_defaults" (
        "id" text primary key not null,
        "bio" text default "unknown",
        "greet" text default hello,
        "flag" boolean default true
      );

      create table "generated_defaults" (
        "g" text generated always as ("v" || '!') virtual,
        "v" text default 'fallback'
      );
    `);

    weights = createWeightsTable();
    notes = createNotesTable();
  });

  afterAll(() => {
    database.close();
  });

  // the inserted-columns/VALUES prefix is what the default handling under test
  // shapes; the returning tail (all columns + the inserted-at timestamp cast)
  // is covered by the getInsertQuery suite above.
  function insertStatement(query: ReturnType<typeof getInsertQuery>): string {
    return query.sql.split(" returning ")[0]!;
  }

  function textType(): Column["datatype"] {
    return {
      affinity: "TEXT",
      group: "string",
      isArray: false,
      isNative: true,
      name: "text",
      options: [],
      schema: "main",
    };
  }

  function integerType(): Column["datatype"] {
    return {
      affinity: "INTEGER",
      group: "numeric",
      isArray: false,
      isNative: true,
      name: "integer",
      options: [],
      schema: "main",
    };
  }

  function column(
    table: string,
    name: string,
    datatype: Column["datatype"],
    overrides: Partial<Column> = {},
  ): Column {
    return {
      datatype,
      defaultValue: null,
      fkColumn: null,
      fkSchema: null,
      fkTable: null,
      isAutoincrement: false,
      isComputed: false,
      isRequired: false,
      name,
      nullable: true,
      pkPosition: null,
      schema: "main",
      table,
      ...overrides,
    };
  }

  // mirrors the PRS-1370 reporter's schema: a required primary key with no
  // database default alongside columns with real database defaults.
  function createWeightsTable(): Table {
    return {
      columns: {
        id: column("weights", "id", textType(), {
          isRequired: true,
          nullable: false,
          pkPosition: 1,
        }),
        weight: column("weights", "weight", integerType(), {
          defaultValue: "0",
          nullable: false,
        }),
        bio: column("weights", "bio", textType(), {
          defaultValue: "'unknown'",
        }),
        name: column("weights", "name", textType(), {
          isRequired: true,
          nullable: false,
        }),
      },
      name: "weights",
      schema: "main",
    };
  }

  function createNotesTable(): Table {
    return {
      columns: {
        created_at: column("notes", "created_at", textType(), {
          defaultValue: "CURRENT_TIMESTAMP",
        }),
        id: column("notes", "id", integerType(), {
          isAutoincrement: true,
          nullable: false,
          pkPosition: 1,
        }),
      },
      name: "notes",
      schema: "main",
    };
  }

  it("omits untouched columns so the database applies its defaults", async () => {
    const query = getInsertQuery({
      rows: [{ id: "w-1", name: "Ada" }],
      table: weights,
    });

    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id", "name") values (?, ?)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.weight).toBe(0);
    expect(results![0]!.bio).toBe("unknown");
  });

  it("stores the database default when a cleared cell is saved", async () => {
    const query = getInsertQuery({
      rows: [{ id: "w-2", name: "Ada", weight: undefined }],
      table: weights,
    });

    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id", "name") values (?, ?)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.weight).toBe(0);
  });

  it("does not store NULL when a nullable column with a default is cleared", async () => {
    const query = getInsertQuery({
      rows: [{ id: "w-3", name: "Ada", bio: undefined }],
      table: weights,
    });

    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id", "name") values (?, ?)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.bio).toBe("unknown");
  });

  it("stores an explicitly typed empty string", async () => {
    const query = getInsertQuery({
      rows: [{ id: "w-4", name: "" }],
      table: weights,
    });

    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id", "name") values (?, ?)',
    );
    expect(query.parameters).toEqual(["w-4", ""]);

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.name).toBe("");
    expect(results![0]!.weight).toBe(0);
    expect(results![0]!.bio).toBe("unknown");
  });

  it("inlines introspected defaults where a multi-row insert leaves a default-having column untouched", async () => {
    const query = getInsertQuery({
      rows: [
        { id: "w-5a", name: "A", weight: 5 },
        { id: "w-5b", name: "B" },
      ],
      table: weights,
    });

    // SQLite cannot express the DEFAULT keyword inside multi-row VALUES, and
    // Kysely would null-fill the missing key; the introspected default is
    // inlined instead.
    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id", "name", "weight") values (?, ?, ?), (?, ?, 0)',
    );
    expect(query.parameters).toEqual(["w-5a", "A", 5, "w-5b", "B"]);

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.weight).toBe(5);
    expect(results![1]!.weight).toBe(0);
    expect(results![1]!.bio).toBe("unknown");
  });

  it("fails loudly for an entirely empty insert instead of storing placeholders", async () => {
    const query = getInsertQuery({ rows: [{}], table: weights });

    expect(insertStatement(query)).toBe(
      'insert into "weights" ("id") values (null)',
    );

    const [error] = await executor.execute(query);

    expect(error?.message).toMatch(/NOT NULL constraint failed/i);
  });

  it("uses the first column's default expression for an entirely empty insert", async () => {
    const query = getInsertQuery({ rows: [{}], table: notes });

    expect(insertStatement(query)).toBe(
      'insert into "notes" ("created_at") values (CURRENT_TIMESTAMP)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.created_at).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(typeof results![0]!.id).toBe("number");
  });

  it("introspection reports a DEFAULT NULL column as having no default", async () => {
    const adapter = createSQLiteAdapter({ executor });
    const [error, result] = await adapter.introspect({});

    expect(error).toBeNull();

    const tables = result!.schemas.main!.tables;

    expect(tables.null_default!.columns.note!.defaultValue).toBeNull();
    expect(tables.null_default!.columns.note!.nullable).toBe(true);
    expect(tables.null_default!.columns.note!.isRequired).toBe(false);

    expect(tables.weights!.columns.weight!.defaultValue).toBe("0");
    expect(tables.weights!.columns.weight!.isRequired).toBe(false);
    expect(tables.weights!.columns.bio!.defaultValue).toBe("'unknown'");
    expect(tables.weights!.columns.name!.defaultValue).toBeNull();
    expect(tables.weights!.columns.name!.isRequired).toBe(true);
  });

  it("introspection converts SQLite string-form defaults to string literals", async () => {
    const adapter = createSQLiteAdapter({ executor });
    const [error, result] = await adapter.introspect({});

    expect(error).toBeNull();

    const columns = result!.schemas.main!.tables.string_defaults!.columns;

    // `default "unknown"` (double-quoted) and `default hello` (bare
    // identifier) both resolve as the strings "unknown"/"hello" when the
    // engine applies them; they must not be inlined as column references.
    expect(columns.bio!.defaultValue).toBe("'unknown'");
    expect(columns.greet!.defaultValue).toBe("'hello'");
    // Keywords keep their verbatim form: they are valid VALUES expressions.
    expect(columns.flag!.defaultValue).toBe("true");
  });

  it("inlines string-form defaults so multi-row inserts apply them", async () => {
    const adapter = createSQLiteAdapter({ executor });
    const [error, result] = await adapter.introspect({});

    expect(error).toBeNull();

    const stringDefaults = result!.schemas.main!.tables.string_defaults!;
    const query = getInsertQuery({
      rows: [{ id: "sd-1" }, { id: "sd-2", bio: "set" }],
      table: stringDefaults,
    });

    expect(insertStatement(query)).toBe(
      'insert into "string_defaults" ("id", "bio") values (?, \'unknown\'), (?, ?)',
    );

    const [executeError, results] = await executor.execute(query);

    expect(executeError).toBeNull();
    expect(results![0]!.bio).toBe("unknown");
    expect(results![0]!.greet).toBe("hello");
    expect(results![1]!.bio).toBe("set");
    expect(results![1]!.greet).toBe("hello");
  });

  it("inserts the database default when every supplied cell was cleared", async () => {
    const query = getInsertQuery({
      rows: [{ created_at: undefined }],
      table: notes,
    });

    // The only supplied cell was cleared, so the row reduces to no keys at
    // all; it must not compile to an invalid values () list.
    expect(insertStatement(query)).toBe(
      'insert into "notes" ("created_at") values (CURRENT_TIMESTAMP)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results![0]!.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("inserts defaults for multi-row inserts whose rows all dropped to empty", async () => {
    const query = getInsertQuery({
      rows: [{ created_at: undefined }, { created_at: undefined }],
      table: notes,
    });

    expect(insertStatement(query)).toBe(
      'insert into "notes" ("created_at") values (CURRENT_TIMESTAMP), (CURRENT_TIMESTAMP)',
    );

    const [error, results] = await executor.execute(query);

    expect(error).toBeNull();
    expect(results).toHaveLength(2);
  });

  it("skips generated columns when a cleared row falls back to a default", async () => {
    const adapter = createSQLiteAdapter({ executor });
    const [error, result] = await adapter.introspect({});

    expect(error).toBeNull();

    const generatedDefaults = result!.schemas.main!.tables.generated_defaults!;

    expect(generatedDefaults.columns.g!.isComputed).toBe(true);

    const query = getInsertQuery({
      rows: [{ v: undefined }],
      table: generatedDefaults,
    });

    // The first column in schema order is generated and cannot appear in an
    // INSERT column list, so the fallback must pick a writable column.
    expect(insertStatement(query)).toBe(
      'insert into "generated_defaults" ("v") values (\'fallback\')',
    );

    const [executeError, results] = await executor.execute(query);

    expect(executeError).toBeNull();
    expect(results![0]!.v).toBe("fallback");
    expect(results![0]!.g).toBe("fallback!");
  });

  it("keeps generated columns out of multi-row inserts with a cleared row", async () => {
    const adapter = createSQLiteAdapter({ executor });
    const [error, result] = await adapter.introspect({});

    expect(error).toBeNull();

    const generatedDefaults = result!.schemas.main!.tables.generated_defaults!;
    const query = getInsertQuery({
      rows: [{ v: undefined }, { v: "set" }],
      table: generatedDefaults,
    });

    expect(insertStatement(query)).toBe(
      'insert into "generated_defaults" ("v") values (\'fallback\'), (?)',
    );

    const [executeError, results] = await executor.execute(query);

    expect(executeError).toBeNull();
    expect(results![0]!.v).toBe("fallback");
    expect(results![0]!.g).toBe("fallback!");
    expect(results![1]!.v).toBe("set");
    expect(results![1]!.g).toBe("set!");
  });
});
