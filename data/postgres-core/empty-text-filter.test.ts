import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

// A text filter with an empty value compares against the empty string, not
// NULL, whether the column is nullable or NOT NULL with a default
// (PRS-1270). Other column types compare an empty value with NULL, so it
// finds nothing rather than erroring the query, also where the column is NOT
// NULL with a default: a filter never compares with `default` (PRS-1736).
// Values go through `coerceToValue`, as the filter inputs do, unless a case
// passes the raw value a URL hash or an embedder can send.
describe("postgres-core empty text filtering", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  let table: Table;

  beforeAll(async () => {
    pglite = new PGlite({ extensions: { citext } });
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create extension if not exists citext;
      create domain "public"."email" as text check (value like '%@%');
      create type "public"."mood" as enum ('ok', 'sad');
      create domain "public"."code" as text;
      create table "public"."f" (
        "id" int primary key,
        "t" text,
        "v" varchar(16),
        "d" text not null default 'x',
        "iv" interval,
        "e" "public"."email",
        "ci" citext,
        "n" int not null default 0,
        "ivd" interval not null default '1 day',
        "ts" timestamptz not null default '2020-01-01',
        "dt" date not null default '2020-01-01',
        "tm" time not null default '00:00',
        "j" jsonb not null default '{}',
        "en" "public"."mood" not null default 'ok',
        "b" boolean not null default false,
        "u" uuid not null default '00000000-0000-0000-0000-000000000000',
        "by" bytea not null default '\\x00',
        "ia" int[] not null default '{}',
        "ed" "public"."email" not null default 'x@y',
        "cd" "public"."code" not null
      );
      insert into "public"."f" ("id", "t", "v", "d", "iv", "e", "ci", "cd") values
        (1, 'a', 'a', 'a', '1 day', 'a@b', 'a', 'a'),
        (2, '', '', '', null, null, '', ''),
        (3, null, null, 'x', null, null, null, 'b');
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.public!.tables.f!;
  }, 120_000);

  afterAll(async () => {
    await pglite.close();
  });

  async function idsFor(
    column: string,
    operator: FilterOperator,
    typed: string,
    options: { raw?: boolean } = {},
  ) {
    const [error, result] = await adapter.query(
      {
        filter: {
          after: "and",
          filters: [
            {
              after: "and",
              column,
              id: "empty-text-filter",
              kind: "ColumnFilter",
              operator,
              value: options.raw
                ? typed
                : coerceToValue(table.columns[column], operator, typed),
            },
          ],
          id: "root",
          kind: "FilterGroup",
        },
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();

    return (result?.rows ?? [])
      .map((row) => Number(row.id))
      .sort((a, b) => a - b);
  }

  it.each([
    ["t", "=", "", [2]],
    ["t", "!=", "", [1]],
    ["v", "=", "", [2]],
    ["v", "!=", "", [1]],
    ["d", "=", "", [2]],
    ["d", "!=", "", [1, 3]],
    ["ci", "=", "", [2]],
    ["ci", "!=", "", [1]],
    ["t", "is", "null", [3]],
    ["t", "is not", "null", [1, 2]],
    ["t", "is", "", [3]],
    ["iv", "=", "", []],
    ["iv", "!=", "", []],
    ["e", "=", "", []],
    ["e", "!=", "", []],
  ] as const)("%s %s %j finds %j", async (column, operator, typed, ids) => {
    await expect(idsFor(column, operator, typed)).resolves.toEqual(ids);
  });

  // Every row holds the column's default. A comparison with the empty value
  // finds no row, and `is` / `is not` with an empty value check for NULL, as
  // they do on a text column. (The filter input turns an empty boolean into
  // `false`, so boolean columns are only covered with the raw value below.)
  it.each(
    ["n", "ivd", "ts", "dt", "tm", "j", "en", "u", "by", "ia", "ed"].flatMap(
      (column) =>
        (
          [
            ["=", []],
            ["!=", []],
            ["is", []],
            ["is not", [1, 2, 3]],
          ] as const
        ).map(([operator, ids]) => [column, operator, ids] as const),
    ),
  )(
    "NOT NULL %s with a default: %s with an empty value finds %j",
    async (column, operator, ids) => {
      await expect(idsFor(column, operator, "")).resolves.toEqual(ids);
    },
  );

  it.each([
    ["n", "="],
    ["n", "!="],
    ["n", "<"],
    ["n", ">="],
    ["ts", ">"],
    ["b", "="],
    ["j", "="],
  ] as const)(
    "NOT NULL %s with a default: raw empty value with %s finds no row",
    async (column, operator) => {
      await expect(
        idsFor(column, operator, "", { raw: true }),
      ).resolves.toEqual([]);
    },
  );

  // Without a default there is no DEFAULT to avoid: an empty value keeps
  // matching an empty value the column can hold.
  it.each([
    ["=", [2]],
    ["!=", [1, 3]],
  ] as const)(
    "NOT NULL domain without a default: %s with an empty value finds %j",
    async (operator, ids) => {
      await expect(idsFor("cd", operator, "")).resolves.toEqual(ids);
    },
  );
});
