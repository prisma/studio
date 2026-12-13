import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { createNodeSQLiteExecutor } from ".";

describe("node-sqlite", () => {
  it("reads integers beyond the 64-bit float's safe range as exact strings", async () => {
    const database = new DatabaseSync(":memory:");
    const executor = createNodeSQLiteExecutor(database);

    database.exec('create table "numbers" ("n" integer)');

    const [insertError, inserted] = await executor.execute({
      parameters: ["9007199254740993"],
      sql: 'insert into "numbers" ("n") values (?) returning "n"',
    });

    expect(insertError).toBeNull();
    expect(inserted).toEqual([{ n: "9007199254740993" }]);

    // Later reads of the row must not throw either.
    const [selectError, rows] = await executor.execute({
      parameters: [],
      sql: 'select "n" from "numbers"',
    });

    expect(selectError).toBeNull();
    expect(rows).toEqual([{ n: "9007199254740993" }]);
  });

  it("reads in-safe-range integers as numbers", async () => {
    const database = new DatabaseSync(":memory:");
    const executor = createNodeSQLiteExecutor(database);

    database.exec('create table "numbers" ("n" integer)');

    const [error, rows] = await executor.execute({
      parameters: [42],
      sql: 'insert into "numbers" ("n") values (?) returning "n"',
    });

    expect(error).toBeNull();
    expect(rows).toEqual([{ n: 42 }]);
  });
});
