import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

/**
 * PRS-1370 / prisma/studio#1498: inserting a row must let the database apply
 * its own defaults, and must never invent a value (such as "") for a column
 * the user did not touch. These tests run real introspection and real inserts.
 */
describe("postgres-core insert defaults", () => {
  let adapter: Adapter;
  let pglite: PGlite;

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create type "public"."user_role" as enum ('User', 'Admin');
      create table "public"."defaults_demo" (
        "serial_id" serial primary key,
        "identity_no" integer generated always as identity,
        "uuid" uuid not null default gen_random_uuid(),
        "created_at" timestamptz not null default now(),
        "weight" integer not null default 0,
        "label" text not null default 'hello',
        "role" "public"."user_role" not null default 'User',
        "nickname" text,
        "note" text default 'note default',
        "doubled" integer generated always as ("weight" * 2) stored
      );
      create table "public"."required_demo" (
        "id" serial primary key,
        "display_name" text not null
      );
      create table "public"."required_types_demo" (
        "id" serial primary key,
        "amount" integer not null,
        "active" boolean not null,
        "due" timestamp not null,
        "meta" jsonb not null
      );
      create table "public"."hostile_demo" (
        "id" serial primary key,
        "a""; drop table hostile_demo; --" text not null default '<img src=x onerror=alert(1)>',
        "b" text not null default ''');drop table hostile_demo;--'
      );
    `);
  });

  afterAll(async () => {
    await pglite.close();
  });

  async function getTable(name: string): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const table = introspection.schemas.public?.tables[name];

    if (!table) {
      throw new Error(`table ${name} not introspected`);
    }

    return table;
  }

  async function insert(name: string, rows: Record<string, unknown>[]) {
    const table = await getTable(name);

    return await adapter.insert({ rows, table }, {});
  }

  it("introspects the database defaults that the insert row shows", async () => {
    const { columns } = await getTable("defaults_demo");

    expect({
      created_at: columns.created_at?.defaultValue,
      identity_no: columns.identity_no?.isAutoincrement,
      label: columns.label?.defaultValue,
      role: columns.role?.defaultValue,
      serial_id: columns.serial_id?.isAutoincrement,
      uuid: columns.uuid?.defaultValue,
      weight: columns.weight?.defaultValue,
      doubled: columns.doubled?.isComputed,
    }).toEqual({
      created_at: "now()",
      identity_no: true,
      label: "'hello'::text",
      role: "'User'::user_role",
      serial_id: true,
      uuid: "gen_random_uuid()",
      weight: "0",
      doubled: true,
    });
  });

  it("lets the database apply every default when nothing is touched", async () => {
    const [error, result] = await insert("defaults_demo", [{}]);

    expect(error).toBeNull();
    const [row] = result!.rows;

    expect(row).toMatchObject({
      doubled: 0,
      label: "hello",
      nickname: null,
      note: "note default",
      role: "User",
      weight: 0,
    });
    expect(row!.serial_id).toEqual(expect.any(Number));
    expect(row!.identity_no).toEqual(expect.any(Number));
    expect(String(row!.uuid)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(row!.created_at).toBeInstanceOf(Date);
  });

  it("keeps untouched columns out of the INSERT so the database fills them", async () => {
    const [error, result] = await insert("defaults_demo", [
      { nickname: "Ada" },
    ]);

    expect(error).toBeNull();
    expect(result!.query.sql).toContain(`("nickname") values ($1)`);
    expect(result!.rows[0]).toMatchObject({
      label: "hello",
      nickname: "Ada",
      role: "User",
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
      { label: "custom" },
      {},
    ]);

    expect(error).toBeNull();
    expect(
      result!.rows.map(({ label, weight }) => ({ label, weight })),
    ).toEqual([
      { label: "hello", weight: 5 },
      { label: "custom", weight: 0 },
      { label: "hello", weight: 0 },
    ]);
  });

  it("fails clearly, instead of storing an empty string, when a required text column is left empty", async () => {
    const [error, result] = await insert("required_demo", [{}]);

    expect(result).toBeUndefined();
    expect(error?.message).toMatch(/display_name/);
    expect(error?.message).toMatch(/not-null|null value/i);

    const { rows } = await pglite.query(
      `select count(*)::int as count from "public"."required_demo"`,
    );
    expect(rows).toEqual([{ count: 0 }]);
  });

  it("does not invent 0, false, 1970 or {} for required columns left empty", async () => {
    const [error] = await insert("required_types_demo", [{}]);

    expect(error?.message).toMatch(/null value|not-null/i);

    const { rows } = await pglite.query(
      `select count(*)::int as count from "public"."required_types_demo"`,
    );
    expect(rows).toEqual([{ count: 0 }]);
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
      "'<img src=x onerror=alert(1)>'::text",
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

    const [typedError, typed] = await adapter.insert(
      { rows: [{ [hostileColumn]: "'); drop table hostile_demo; --" }], table },
      {},
    );
    expect(typedError).toBeNull();
    expect(typed!.rows[0]).toMatchObject({
      [hostileColumn]: "'); drop table hostile_demo; --",
    });

    const { rows } = await pglite.query(
      `select count(*)::int as count from "public"."hostile_demo"`,
    );
    expect(rows).toEqual([{ count: 2 }]);
  });
});
