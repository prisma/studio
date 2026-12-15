import { startPrismaDevServer } from "@prisma/dev";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import type { Executor } from "../executor";
import { createPostgresAdapter } from "../postgres-core/adapter";
import { createPostgresJSExecutor } from "./index";

type PrismaDevServer = Awaited<ReturnType<typeof startPrismaDevServer>>;

/**
 * Studio's BFF sends query results to the browser as JSON, which has no
 * NaN or Infinity: `JSON.stringify` writes both as `null`. This mirrors that
 * hop so the assertions see what the table view receives.
 */
function overTheWire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("postgresjs NaN and infinite floating-point values (ppg-dev)", () => {
  let prismaDevServer: PrismaDevServer;
  let postgresClient: Sql;
  let executor: Executor;
  let adapter: Adapter;
  let table: Table;
  let keyedTable: Table;

  beforeAll(async () => {
    prismaDevServer = await startPrismaDevServer({
      name: `studio-special-floats-${process.pid}`,
    });

    postgresClient = postgres(prismaDevServer.database.connectionString, {
      max: 1,
    });

    executor = createPostgresJSExecutor(postgresClient);
    adapter = createPostgresAdapter({ executor });

    const [setupError] = await executor.execute({
      parameters: [],
      sql: `
        create table "public"."metrics" (
          id integer primary key,
          name text,
          v double precision,
          r real,
          n numeric,
          v_list double precision[]
        );

        insert into "public"."metrics" (id, name, v, r, n, v_list) values
          (1, 'nan', 'NaN', 'NaN', 'NaN', array['NaN', 1.5]::double precision[]),
          (2, 'inf', 'Infinity', 'Infinity', 'Infinity', array['Infinity']::double precision[]),
          (3, 'neg', '-Infinity', '-Infinity', '-Infinity', array['-Infinity']::double precision[]),
          (4, 'x', 1.5, 2.5, 3.5, array[1.5]::double precision[]),
          (5, 'null', null, null, null, null);

        create table "public"."keyed_by_float" (
          k double precision primary key,
          label text
        );

        insert into "public"."keyed_by_float" (k, label) values
          ('NaN', 'nan'), ('Infinity', 'inf'), ('-Infinity', 'neg'), (1.5, 'x');
      `,
    });

    if (setupError) {
      throw setupError;
    }

    const [introspectionError, introspection] = await adapter.introspect({});

    if (introspectionError) {
      throw introspectionError;
    }

    table = introspection.schemas.public!.tables.metrics!;
    keyedTable = introspection.schemas.public!.tables.keyed_by_float!;
  }, 60_000);

  afterAll(async () => {
    await postgresClient?.end();
    await prismaDevServer?.close();
  });

  async function readMetrics() {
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

    return overTheWire(result!.rows);
  }

  it("keeps NaN and ±Infinity distinct from NULL in table rows", async () => {
    const rows = await readMetrics();

    expect(
      rows.map(({ id, n, r, v, v_list }) => ({ id, n, r, v, v_list })),
    ).toEqual([
      { id: 1, n: "NaN", r: "NaN", v: "NaN", v_list: ["NaN", 1.5] },
      {
        id: 2,
        n: "Infinity",
        r: "Infinity",
        v: "Infinity",
        v_list: ["Infinity"],
      },
      {
        id: 3,
        n: "-Infinity",
        r: "-Infinity",
        v: "-Infinity",
        v_list: ["-Infinity"],
      },
      { id: 4, n: "3.5", r: 2.5, v: 1.5, v_list: [1.5] },
      { id: 5, n: null, r: null, v: null, v_list: null },
    ]);
  });

  it("keeps NaN and ±Infinity in SQL view results", async () => {
    const [error, result] = await adapter.raw(
      {
        sql: "select 'NaN'::float8 as nan, 'Infinity'::float4 as inf, '-Infinity'::float8 as neg, 1.5::float8 as finite",
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(overTheWire(result!.rows)).toEqual([
      { finite: 1.5, inf: "Infinity", nan: "NaN", neg: "-Infinity" },
    ]);
  });

  it("keeps NULL elements of float arrays as NULL", async () => {
    // postgres.js hands an unquoted NULL array element to the element
    // parser as the text "NULL", which `+text` also reads as NaN.
    const [error, result] = await adapter.raw(
      {
        sql: "select array[null, 'NaN', 1.5]::float8[] as doubles, array[[null, 'Infinity'], ['-Infinity', null]]::float4[] as reals",
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result!.rows).toEqual([
      {
        doubles: [null, "NaN", 1.5],
        reals: [
          [null, "Infinity"],
          ["-Infinity", null],
        ],
      },
    ]);
  });

  it("returns them as text to other queries on the same client", async () => {
    // The executor changes the parsers of the client it is given, so a host
    // that shares the client sees the same text.
    const rows = await postgresClient<
      { inf: unknown; nan: unknown; finite: unknown }[]
    >`select 'NaN'::float8 as nan, '-Infinity'::float4 as inf, 2.5::float8 as finite`;

    expect([...rows]).toEqual([{ finite: 2.5, inf: "-Infinity", nan: "NaN" }]);
  });

  it("saving another column of the row leaves the special values in place", async () => {
    const rows = await readMetrics();

    for (const row of rows.slice(0, 3)) {
      const [updateError] = await adapter.update(
        { changes: { name: `${String(row.name)} (renamed)` }, row, table },
        {},
      );

      expect(updateError).toBeNull();
    }

    const [error, stored] = await executor.execute({
      parameters: [],
      sql: `select id, name, v::text, r::text, n::text, v_list::text from "public"."metrics" where id <= 3 order by id`,
    });

    expect(error).toBeNull();
    expect(stored).toEqual([
      {
        id: 1,
        n: "NaN",
        name: "nan (renamed)",
        r: "NaN",
        v: "NaN",
        v_list: "{NaN,1.5}",
      },
      {
        id: 2,
        n: "Infinity",
        name: "inf (renamed)",
        r: "Infinity",
        v: "Infinity",
        v_list: "{Infinity}",
      },
      {
        id: 3,
        n: "-Infinity",
        name: "neg (renamed)",
        r: "-Infinity",
        v: "-Infinity",
        v_list: "{-Infinity}",
      },
    ]);
  });

  it("saves a row whose primary key is NaN or ±Infinity", async () => {
    const [readError, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
        fullTableSearchTerm: undefined,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column: "label", direction: "asc" }],
        table: keyedTable,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(readError).toBeNull();

    const rows = overTheWire(result!.rows).filter((row) => row.label !== "x");

    expect(rows.map(({ k, label }) => ({ k, label }))).toEqual([
      { k: "Infinity", label: "inf" },
      { k: "NaN", label: "nan" },
      { k: "-Infinity", label: "neg" },
    ]);

    for (const row of rows) {
      const [updateError, updated] = await adapter.update(
        { changes: { label: `${String(row.label)}!` }, row, table: keyedTable },
        {},
      );

      expect(updateError).toBeNull();
      expect(overTheWire(updated?.row)).toMatchObject({
        k: row.k,
        label: `${String(row.label)}!`,
      });
    }

    const [error, stored] = await executor.execute({
      parameters: [],
      sql: `select k::text, label from "public"."keyed_by_float" order by label`,
    });

    expect(error).toBeNull();
    expect(stored).toEqual([
      { k: "Infinity", label: "inf!" },
      { k: "NaN", label: "nan!" },
      { k: "-Infinity", label: "neg!" },
      { k: "1.5", label: "x" },
    ]);
  });
});
