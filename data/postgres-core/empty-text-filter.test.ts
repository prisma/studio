import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

// A text filter with an empty value compares against the empty string, not
// NULL, whether the column is nullable or NOT NULL with a default
// (PRS-1270). Values go through `coerceToValue`, as the filter inputs do.
describe("postgres-core empty text filtering", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  let table: Table;

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create table "public"."f" (
        "id" int primary key,
        "t" text,
        "v" varchar(16),
        "d" text not null default 'x'
      );
      insert into "public"."f" ("id", "t", "v", "d") values
        (1, 'a', 'a', 'a'),
        (2, '', '', ''),
        (3, null, null, 'x');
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
              value: coerceToValue(table.columns[column], operator, typed),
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

    return (result?.rows ?? []).map((row) => Number(row.id)).sort();
  }

  it.each([
    ["t", "=", "", [2]],
    ["t", "!=", "", [1]],
    ["v", "=", "", [2]],
    ["v", "!=", "", [1]],
    ["d", "=", "", [2]],
    ["d", "!=", "", [1, 3]],
    ["t", "is", "null", [3]],
    ["t", "is not", "null", [1, 2]],
  ] as const)("%s %s %j finds %j", async (column, operator, typed, ids) => {
    await expect(idsFor(column, operator, typed)).resolves.toEqual(ids);
  });
});
