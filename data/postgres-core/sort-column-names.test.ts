import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, SortDirection, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";
import { getSelectQuery } from "./dml";

// Sorting by a column must work whatever its name holds. A space or a `.` in
// the name must not change what the sort refers to (PRS-1615).
describe("postgres-core sorts by columns with any name", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  let people: Table;
  let dotted: Table;

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create table "public"."people" (
        "id" integer primary key,
        "first name" text not null,
        "score total" integer not null
      );
      insert into "public"."people" ("id", "first name", "score total") values
        (1, 'carol smith', 20),
        (2, 'alice smith', 3),
        (3, 'bob jones', 100);
      create table "public"."dotted" (
        "id" integer primary key,
        "a.b" text not null,
        "score.total" integer not null
      );
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    people = introspection.schemas.public!.tables.people!;
    dotted = introspection.schemas.public!.tables.dotted!;
  }, 120_000);

  afterAll(async () => {
    await pglite.close();
  });

  async function idsSortedBy(
    column: string,
    direction: SortDirection,
    fullTableSearchTerm?: string,
  ) {
    const [error, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
        fullTableSearchTerm,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column, direction }],
        table: people,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();

    return (result?.rows ?? []).map((row) => Number(row.id));
  }

  it.each([
    ["first name", "asc", [2, 3, 1]],
    ["first name", "desc", [1, 3, 2]],
    // Numeric columns sort through a cast, so 3 < 20 < 100 rather than as text.
    ["score total", "asc", [2, 1, 3]],
    ["score total", "desc", [3, 1, 2]],
  ] as const)("sorts by %j %s", async (column, direction, ids) => {
    await expect(idsSortedBy(column, direction)).resolves.toEqual(ids);
  });

  // A table search builds its query on a separate path, which sorts too.
  it.each([
    ["first name", "asc", [2, 1]],
    ["first name", "desc", [1, 2]],
    ["score total", "asc", [2, 1]],
    ["score total", "desc", [1, 2]],
  ] as const)(
    "sorts by %j %s while searching the table",
    async (column, direction, ids) => {
      // "smith" matches carol and alice, not bob.
      await expect(idsSortedBy(column, direction, "smith")).resolves.toEqual(
        ids,
      );
    },
  );

  it.each([
    ["a.b", 'order by "a.b" desc'],
    ["score.total", 'order by cast("score.total" as numeric) desc'],
  ] as const)(
    "orders by %j as one column, not a table and a column",
    (column, orderBy) => {
      const query = getSelectQuery({
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [{ column, direction: "desc" }],
        table: dotted,
      });

      expect(query.sql).toContain(orderBy);
    },
  );
});
