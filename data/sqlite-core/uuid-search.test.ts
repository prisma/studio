import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

// A column declared `UUID` has NUMERIC affinity in SQLite, so full-table
// search cannot fall back to a text match on it: only the typed uuid
// predicate can find a row by its id (PRS-1280).
describe("sqlite-core uuid full-table search", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let table: Table;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    database.exec(`
      create table "uuid_rows" ("id" UUID primary key, "label" text not null);
      insert into "uuid_rows" ("id", "label") values
        ('3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'v4'),
        ('01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60', 'v7'),
        ('00000000-0000-0000-0000-000000000000', 'nil'),
        ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'max');
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.main!.tables.uuid_rows!;
  });

  afterAll(() => {
    database.close();
  });

  it.each([
    ["v4", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
  ])("finds the %s row for %j", async (label, value) => {
    const [error, result] = await adapter.query(
      {
        filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
        fullTableSearchTerm: value,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result?.rows.map((row) => row.label)).toEqual([label]);
  });
});
