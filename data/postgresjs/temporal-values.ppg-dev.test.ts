import { startPrismaDevServer } from "@prisma/dev";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createPostgresAdapter } from "../postgres-core/adapter";
import { createPostgresJSExecutor } from "./index";

type PrismaDevServer = Awaited<ReturnType<typeof startPrismaDevServer>>;

describe("postgresjs temporal values outside the JS Date range (ppg-dev)", () => {
  let prismaDevServer: PrismaDevServer;
  let postgresClient: Sql;
  let adapter: Adapter;
  let table: Table;
  let microsecondTable: Table;

  beforeAll(async () => {
    prismaDevServer = await startPrismaDevServer({
      name: `studio-temporal-values-${process.pid}`,
    });

    postgresClient = postgres(prismaDevServer.database.connectionString, {
      max: 1,
    });

    const executor = createPostgresJSExecutor(postgresClient);
    adapter = createPostgresAdapter({ executor });

    const [setupError] = await executor.execute({
      parameters: [],
      sql: `
        create table "public"."infinite_timestamps" (
          id integer primary key,
          ts timestamp,
          ts_tz timestamptz,
          day date,
          ts_list timestamp[]
        );

        insert into "public"."infinite_timestamps" (id, ts, ts_tz, day, ts_list) values
          (1, '2026-11-28 09:30:00', '2026-11-28 09:30:00+00', '2026-11-28', array['2026-11-28 09:30:00']::timestamp[]),
          (2, 'infinity', 'infinity', 'infinity', array['infinity', '2026-11-28 09:30:00']::timestamp[]),
          (3, '-infinity', '-infinity', '-infinity', array['-infinity']::timestamp[]),
          (4, '2000-01-01 00:00:00 BC', null, '2000-01-01 BC', null);

        create table "public"."microsecond_events" (
          id integer primary key,
          ts timestamp(6),
          ts_tz timestamptz(6),
          label text
        );

        insert into "public"."microsecond_events" (id, ts, ts_tz, label) values
          (1, '2026-03-29 01:02:03.123456', '2026-03-29 01:02:03.123456+00', 'first');
      `,
    });

    if (setupError) {
      throw setupError;
    }

    const [introspectionError, introspection] = await adapter.introspect({});

    if (introspectionError) {
      throw introspectionError;
    }

    table = introspection.schemas.public!.tables.infinite_timestamps!;
    microsecondTable = introspection.schemas.public!.tables.microsecond_events!;
  }, 60_000);

  afterAll(async () => {
    await postgresClient?.end();
    await prismaDevServer?.close();
  });

  it("loads every row of a table that contains infinite and BC timestamps", async () => {
    const [error, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
        fullTableSearchTerm: undefined,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column: "id", direction: "asc" }],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(
      result?.rows.map(({ day, id, ts, ts_list, ts_tz }) => ({
        day,
        id,
        ts,
        ts_list,
        ts_tz,
      })),
    ).toEqual([
      {
        day: "2026-11-28",
        id: 1,
        ts: "2026-11-28T09:30:00Z",
        ts_list: ["2026-11-28T09:30:00Z"],
        ts_tz: "2026-11-28T09:30:00Z",
      },
      {
        day: "infinity",
        id: 2,
        ts: "infinity",
        ts_list: ["infinity", "2026-11-28T09:30:00Z"],
        ts_tz: "infinity",
      },
      {
        day: "-infinity",
        id: 3,
        ts: "-infinity",
        ts_list: ["-infinity"],
        ts_tz: "-infinity",
      },
      {
        day: "2000-01-01 BC",
        id: 4,
        ts: "2000-01-01 00:00:00 BC",
        ts_list: null,
        ts_tz: null,
      },
    ]);
  });

  it("returns infinite temporal literals from SQL view queries", async () => {
    const [error, result] = await adapter.raw(
      {
        sql: "select 'infinity'::timestamp as ts, '-infinity'::timestamptz as ts_tz, 'infinity'::date as day",
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result?.rows).toEqual([
      { day: "infinity", ts: "infinity", ts_tz: "-infinity" },
    ]);
  });

  it("filters infinite timestamps with comparison operators", async () => {
    const [error, result] = await adapter.query(
      {
        filter: {
          after: "and",
          filters: [
            {
              after: "and",
              column: "ts",
              id: "ts-filter",
              kind: "ColumnFilter",
              operator: ">",
              value: "2100-01-01",
            },
          ],
          id: "root",
          kind: "FilterGroup",
        },
        fullTableSearchTerm: undefined,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column: "id", direction: "asc" }],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result?.rows.map((row) => row.id)).toEqual([2]);
  });

  it.each([
    { column: "ts", expectedIds: [2], value: "infinity" },
    { column: "ts_tz", expectedIds: [3], value: "-infinity" },
    { column: "day", expectedIds: [2], value: "infinity" },
  ])(
    "filters $column equal to $value",
    async ({ column, expectedIds, value }) => {
      const [error, result] = await adapter.query(
        {
          filter: {
            after: "and",
            filters: [
              {
                after: "and",
                column,
                id: "equality-filter",
                kind: "ColumnFilter",
                operator: "=",
                value,
              },
            ],
            id: "root",
            kind: "FilterGroup",
          },
          fullTableSearchTerm: undefined,
          pageIndex: 0,
          pageSize: 25,
          sortOrder: [{ column: "id", direction: "asc" }],
          table,
        },
        { abortSignal: new AbortController().signal },
      );

      expect(error).toBeNull();
      expect(result?.rows.map((row) => row.id)).toEqual(expectedIds);
    },
  );

  it("saves infinite and BC temporal values typed into a cell", async () => {
    const [error, result] = await adapter.update(
      {
        changes: {
          day: "2000-01-01 BC",
          ts: "-infinity",
          ts_tz: "infinity",
        },
        row: { id: 1 },
        table,
      },
      {},
    );

    expect(error).toBeNull();
    expect(result?.row).toEqual(
      expect.objectContaining({
        day: "2000-01-01 BC",
        id: 1,
        ts: "-infinity",
        ts_tz: "infinity",
      }),
    );
  });

  it("reads timestamp(6) and timestamptz(6) with all stored fractional digits", async () => {
    const [error, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
        fullTableSearchTerm: undefined,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column: "id", direction: "asc" }],
        table: microsecondTable,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(
      result?.rows.map(({ id, label, ts, ts_tz }) => ({
        id,
        label,
        ts,
        ts_tz,
      })),
    ).toEqual([
      {
        id: 1,
        ts: "2026-03-29T01:02:03.123456Z",
        ts_tz: "2026-03-29T01:02:03.123456Z",
        label: "first",
      },
    ]);
  });

  it("leaves stored microsecond timestamps byte-for-byte equal when another column is saved", async () => {
    const [error, result] = await adapter.update(
      {
        changes: { label: "edited" },
        row: { id: 1 },
        table: microsecondTable,
      },
      {},
    );

    expect(error).toBeNull();
    expect(result?.row).toEqual(
      expect.objectContaining({
        id: 1,
        ts: "2026-03-29T01:02:03.123456Z",
        ts_tz: "2026-03-29T01:02:03.123456Z",
        label: "edited",
      }),
    );

    const [rawError, raw] = await adapter.raw(
      {
        sql: `select ts::text as ts, ts_tz::text as ts_tz from "public"."microsecond_events" where id = 1`,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(rawError).toBeNull();
    expect(raw?.rows).toEqual([
      {
        ts: "2026-03-29 01:02:03.123456",
        ts_tz: "2026-03-29 01:02:03.123456+00",
      },
    ]);
  });

  it("stores all six fractional digits typed into a cell for both timestamp types", async () => {
    const [error, result] = await adapter.update(
      {
        changes: {
          ts: "2027-06-15 10:20:30.654321",
          ts_tz: "2027-06-15 10:20:30.654321+00",
        },
        row: { id: 1 },
        table: microsecondTable,
      },
      {},
    );

    expect(error).toBeNull();
    expect(result?.row).toEqual(
      expect.objectContaining({
        id: 1,
        ts: "2027-06-15T10:20:30.654321Z",
        ts_tz: "2027-06-15T10:20:30.654321Z",
      }),
    );

    const [rawError, raw] = await adapter.raw(
      {
        sql: `select ts::text as ts, ts_tz::text as ts_tz from "public"."microsecond_events" where id = 1`,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(rawError).toBeNull();
    expect(raw?.rows).toEqual([
      {
        ts: "2027-06-15 10:20:30.654321",
        ts_tz: "2027-06-15 10:20:30.654321+00",
      },
    ]);
  });
});
