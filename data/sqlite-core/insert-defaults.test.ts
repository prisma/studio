import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import type { Executor } from "../executor";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

/**
 * PRS-1370 / prisma/studio#1498: inserting a row must let SQLite apply its own
 * defaults, and must never invent a value (such as "") for a column the user
 * did not touch. SQLite has no `DEFAULT` keyword inside `VALUES`, so rows that
 * leave different columns untouched need their own statements.
 */
describe("sqlite-core insert defaults", () => {
  let adapter: Adapter;
  let database: DatabaseSync;

  beforeAll(() => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    database.exec(`
      create table "defaults_demo" (
        "id" integer primary key,
        "uuid" text not null default (lower(hex(randomblob(16)))),
        "created_at" text not null default current_timestamp,
        "weight" integer not null default 0,
        "label" text not null default 'hello',
        "role" text not null default 'User' check ("role" in ('User', 'Admin')),
        "nickname" text,
        "note" text default 'note default',
        "doubled" integer generated always as ("weight" * 2) virtual
      );
      create table "required_demo" (
        "id" integer primary key,
        "display_name" text not null
      );
      create table "required_types_demo" (
        "id" integer primary key,
        "amount" integer not null,
        "active" boolean not null,
        "due" datetime not null
      );
      create table "hostile_demo" (
        "id" integer primary key,
        "a""; drop table hostile_demo; --" text not null default '<img src=x onerror=alert(1)>',
        "b" text not null default ''');drop table hostile_demo;--'
      );
    `);
  });

  afterAll(() => {
    database.close();
  });

  async function getTable(name: string): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const table = introspection.schemas.main?.tables[name];

    if (!table) {
      throw new Error(`table ${name} not introspected`);
    }

    return table;
  }

  async function insert(name: string, rows: Record<string, unknown>[]) {
    const table = await getTable(name);

    return await adapter.insert({ rows, table }, {});
  }

  function count(name: string): number {
    const row = database
      .prepare(`select count(*) as count from "${name}"`)
      .get() as { count: number };

    return Number(row.count);
  }

  it("introspects the database defaults that the insert row shows", async () => {
    const { columns } = await getTable("defaults_demo");

    expect({
      created_at: columns.created_at?.defaultValue,
      doubled: columns.doubled?.isComputed,
      id: columns.id?.isAutoincrement,
      label: columns.label?.defaultValue,
      role: columns.role?.defaultValue,
      uuid: columns.uuid?.defaultValue,
      weight: columns.weight?.defaultValue,
    }).toEqual({
      created_at: "current_timestamp",
      doubled: true,
      id: true,
      label: "'hello'",
      role: "'User'",
      uuid: "lower(hex(randomblob(16)))",
      weight: "0",
    });
  });

  it("lets SQLite apply every default when nothing is touched", async () => {
    const [error, result] = await insert("defaults_demo", [{}]);

    expect(error).toBeNull();
    const [row] = result!.rows;

    expect(row).toMatchObject({
      label: "hello",
      nickname: null,
      note: "note default",
      role: "User",
      weight: 0,
    });
    expect(row!.id).toEqual(expect.any(Number));
    expect(String(row!.uuid)).toMatch(/^[0-9a-f]{32}$/);
    expect(String(row!.created_at)).toMatch(/^\d{4}-\d{2}-\d{2} /);
  });

  it("keeps untouched columns out of the INSERT so SQLite fills them", async () => {
    const [error, result] = await insert("defaults_demo", [
      { nickname: "Ada" },
    ]);

    expect(error).toBeNull();
    expect(result!.query.sql).toContain(`("nickname") values (?)`);
    expect(result!.rows[0]).toMatchObject({
      label: "hello",
      nickname: "Ada",
      weight: 0,
    });
  });

  it("stores an explicit empty string as an empty string", async () => {
    const [error, result] = await insert("defaults_demo", [
      { label: "", nickname: "", note: "" },
    ]);

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject({
      label: "",
      nickname: "",
      note: "",
    });
  });

  it("stores an explicit NULL as NULL, even where the column has a default", async () => {
    const [error, result] = await insert("defaults_demo", [
      { nickname: null, note: null },
    ]);

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject({ nickname: null, note: null });
  });

  it("applies each row's own defaults when rows touch different columns", async () => {
    const [error, result] = await insert("defaults_demo", [
      { weight: 5 },
      { note: "custom" },
      {},
    ]);

    expect(error).toBeNull();
    expect(result!.rows.map(({ note, weight }) => ({ note, weight }))).toEqual([
      { note: "note default", weight: 5 },
      { note: "custom", weight: 0 },
      { note: "note default", weight: 0 },
    ]);
  });

  it("saves nothing when rows need several statements and the connection has no transactions", async () => {
    const executeOnly: Executor = { ...createNodeSQLiteExecutor(database) };
    delete executeOnly.executeTransaction;
    const adapterWithoutTransactions = createSQLiteAdapter({
      executor: executeOnly,
    });
    const table = await getTable("defaults_demo");
    const before = count("defaults_demo");

    const [error] = await adapterWithoutTransactions.insert(
      { rows: [{ weight: 5 }, { note: "custom" }], table },
      {},
    );

    expect(error?.message).toMatch(/Nothing was saved/);
    expect(count("defaults_demo")).toBe(before);
  });

  it("fails clearly, instead of storing an empty string, when a required text column is left empty", async () => {
    const [error, result] = await insert("required_demo", [{}]);

    expect(result).toBeUndefined();
    expect(error?.message).toMatch(/NOT NULL constraint failed/);
    expect(error?.message).toMatch(/display_name/);
    expect(count("required_demo")).toBe(0);
  });

  it("does not invent 0, false or 1970 for required columns left empty", async () => {
    const [error] = await insert("required_types_demo", [{}]);

    expect(error?.message).toMatch(/NOT NULL constraint failed/);
    expect(count("required_types_demo")).toBe(0);
  });

  it("stores an explicit empty string in a required text column with no default", async () => {
    const [error, result] = await insert("required_demo", [
      { display_name: "" },
    ]);

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject({ display_name: "" });
  });

  it("treats hostile column names and default expressions as data", async () => {
    const table = await getTable("hostile_demo");
    const hostileColumn = `a"; drop table hostile_demo; --`;

    expect(table.columns[hostileColumn]?.defaultValue).toBe(
      "'<img src=x onerror=alert(1)>'",
    );

    const [untouchedError, untouched] = await adapter.insert(
      { rows: [{}], table },
      {},
    );
    expect(untouchedError).toBeNull();
    expect(untouched!.rows[0]).toMatchObject({
      [hostileColumn]: "<img src=x onerror=alert(1)>",
      b: "');drop table hostile_demo;--",
    });

    const [typedError] = await adapter.insert(
      { rows: [{ [hostileColumn]: "'); drop table hostile_demo; --" }], table },
      {},
    );
    expect(typedError).toBeNull();
    expect(count("hostile_demo")).toBe(2);
  });
});
