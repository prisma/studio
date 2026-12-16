import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, SortDirection, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";
import { getSelectQuery } from "./dml";

// Sorting by a column must work whatever its name holds. A space or a `.` in
// the name must not change what the sort refers to (PRS-1615).
describe("sqlite-core sorts by columns with any name", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let people: Table;
  let dotted: Table;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    database.exec(`
      create table "people" (
        "id" integer primary key,
        "first name" text not null,
        "score total" integer not null
      );
      insert into "people" ("id", "first name", "score total") values
        (1, 'carol', 20),
        (2, 'alice', 3),
        (3, 'bob', 100);
      create table "dotted" (
        "id" integer primary key,
        "a.b" text not null,
        "score.total" integer not null
      );
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    people = introspection.schemas.main!.tables.people!;
    dotted = introspection.schemas.main!.tables.dotted!;
  });

  afterAll(() => {
    database.close();
  });

  async function idsSortedBy(column: string, direction: SortDirection) {
    const [error, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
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
    ["score total", "asc", [2, 1, 3]],
    ["score total", "desc", [3, 1, 2]],
  ] as const)("sorts by %j %s", async (column, direction, ids) => {
    await expect(idsSortedBy(column, direction)).resolves.toEqual(ids);
  });

  it.each([
    ["a.b", 'order by "a.b" desc'],
    ["score.total", 'order by "score.total" desc'],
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
