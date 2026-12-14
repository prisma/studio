import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

/**
 * PRS-1370 / prisma/studio#1498 (reported on MySQL 8): inserting a row must let
 * MySQL apply its own defaults, and must never invent a value (such as "") for
 * a column the user did not touch. Real introspection, real inserts.
 */
describeMysql("mysql-core insert defaults", () => {
  let adapter: Adapter;
  let pool: Pool;

  const tables = [
    "insert_defaults_demo",
    "insert_required_types_demo",
    "insert_userrole_demo",
    "insert_hostile_demo",
    "insert_atomic_demo",
    "insert_composite_demo",
  ];

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    for (const table of tables) {
      await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
    }

    await pool.query(`
      CREATE TABLE insert_defaults_demo (
        id INT AUTO_INCREMENT PRIMARY KEY,
        uuid CHAR(36) NOT NULL DEFAULT (UUID()),
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        weight INT NOT NULL DEFAULT 0,
        label VARCHAR(191) NOT NULL DEFAULT 'hello',
        role ENUM('User', 'Admin') NOT NULL DEFAULT 'User',
        nickname VARCHAR(191),
        note VARCHAR(191) DEFAULT 'note default',
        doubled INT GENERATED ALWAYS AS (weight * 2) STORED
      )
    `);

    await pool.query(`
      CREATE TABLE insert_required_types_demo (
        id INT AUTO_INCREMENT PRIMARY KEY,
        display_name VARCHAR(191) NOT NULL,
        amount INT NOT NULL,
        active BOOLEAN NOT NULL,
        due DATETIME NOT NULL,
        meta JSON NOT NULL
      )
    `);

    // The reporter's table from prisma/studio#1498, as \`prisma db push\` creates
    // it on MySQL. \`@default(ulid())\` lives only in Prisma Client, so the
    // database has no default for \`id\`.
    await pool.query(`
      CREATE TABLE \`insert_userrole_demo\` (
        \`id\` VARCHAR(191) NOT NULL,
        \`weight\` INT NOT NULL DEFAULT 0,
        \`name\` ENUM('User', 'Admin') NOT NULL,
        \`displayName\` VARCHAR(191) NOT NULL,
        UNIQUE INDEX \`insert_userrole_demo_name_key\`(\`name\`),
        PRIMARY KEY (\`id\`)
      )
    `);

    await pool.query(`
      CREATE TABLE insert_atomic_demo (
        id INT AUTO_INCREMENT PRIMARY KEY,
        display_name VARCHAR(191) NOT NULL
      )
    `);

    // The AUTO_INCREMENT id is only part of the key, so reading new rows
    // back by id can also match a row that was there before.
    await pool.query(`
      CREATE TABLE insert_composite_demo (
        id INT AUTO_INCREMENT,
        tenant VARCHAR(20) NOT NULL DEFAULT 'x',
        name VARCHAR(20),
        PRIMARY KEY (id, tenant)
      )
    `);
    await pool.query(
      "INSERT INTO insert_composite_demo (id, tenant, name) VALUES (1, 'a', 'existing')",
    );

    await pool.query(`
      CREATE TABLE insert_hostile_demo (
        id INT AUTO_INCREMENT PRIMARY KEY,
        \`a\`\`); drop table insert_hostile_demo;\` VARCHAR(191) NOT NULL DEFAULT '<img src=x onerror=alert(1)>',
        b VARCHAR(191) NOT NULL DEFAULT ''');drop table insert_hostile_demo;--'
      )
    `);
  });

  afterAll(async () => {
    for (const table of tables) {
      await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
    }

    await pool.end();
  });

  async function getTable(name: string): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const table = Object.values(introspection.schemas)
      .map((schema) => schema.tables[name])
      .find(Boolean);

    if (!table) {
      throw new Error(`table ${name} not introspected`);
    }

    return table;
  }

  async function insert(name: string, rows: Record<string, unknown>[]) {
    const table = await getTable(name);

    return await adapter.insert({ rows, table }, {});
  }

  async function count(name: string): Promise<number> {
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS count FROM \`${name}\``,
    );

    return Number((rows as { count: number }[])[0]!.count);
  }

  it("introspects the database defaults that the insert row shows", async () => {
    const { columns } = await getTable("insert_defaults_demo");

    expect({
      created_at: columns.created_at?.defaultValue,
      doubled: columns.doubled?.isComputed,
      id: columns.id?.isAutoincrement,
      label: columns.label?.defaultValue,
      role: columns.role?.defaultValue,
      uuid: columns.uuid?.defaultValue,
      weight: columns.weight?.defaultValue,
    }).toEqual({
      created_at: "CURRENT_TIMESTAMP(3)",
      doubled: true,
      id: true,
      label: "hello",
      role: "User",
      uuid: "uuid()",
      weight: "0",
    });
  });

  it("lets MySQL apply every default when nothing is touched", async () => {
    const [error, result] = await insert("insert_defaults_demo", [{}]);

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
    expect(String(row!.uuid)).toMatch(/^[0-9a-f-]{36}$/);
    expect(row!.created_at).toBeTruthy();
  });

  it("keeps untouched columns out of the INSERT so MySQL fills them", async () => {
    const [error, result] = await insert("insert_defaults_demo", [
      { nickname: "Ada" },
    ]);

    expect(error).toBeNull();
    expect(result!.query.sql).toContain("(`nickname`) values (?)");
    expect(result!.rows[0]).toMatchObject({
      label: "hello",
      nickname: "Ada",
      weight: 0,
    });
  });

  it("stores an explicit empty string as an empty string", async () => {
    const [error, result] = await insert("insert_defaults_demo", [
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
    const [error, result] = await insert("insert_defaults_demo", [
      { nickname: null, note: null },
    ]);

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject({ nickname: null, note: null });
  });

  it("applies each row's own defaults when rows touch different columns", async () => {
    const [error, result] = await insert("insert_defaults_demo", [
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

  it("reporter's table: fails clearly instead of storing an empty displayName", async () => {
    const [error] = await insert("insert_userrole_demo", [
      { id: "01JTESTULID0000000000000000", name: "User" },
    ]);

    expect(error?.message).toMatch(/displayName/);
    expect(await count("insert_userrole_demo")).toBe(0);
  });

  it("reporter's table: applies weight's default and keeps an explicit empty displayName", async () => {
    const [error, result] = await insert("insert_userrole_demo", [
      { displayName: "", id: "01JTESTULID0000000000000001", name: "Admin" },
    ]);

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject({
      displayName: "",
      name: "Admin",
      weight: 0,
    });
  });

  it("reporter's table: names the primary key column when it is left empty", async () => {
    const before = await count("insert_userrole_demo");
    const [error] = await insert("insert_userrole_demo", [
      { displayName: "Users", name: "User" },
    ]);

    expect(error?.message).toMatch(/"id"/);
    // Nothing was written, whether or not earlier tests added rows.
    expect(await count("insert_userrole_demo")).toBe(before);
  });

  it("does not invent '', 0, false, 1970 or {} for required columns left empty", async () => {
    const [error] = await insert("insert_required_types_demo", [{}]);

    expect(error?.message).toMatch(/doesn't have a default value/);
    expect(await count("insert_required_types_demo")).toBe(0);
  });

  it("saves several new rows all or nothing, so saving again after an error doesn't duplicate rows", async () => {
    const [error] = await insert("insert_atomic_demo", [
      { display_name: "first" },
      {},
    ]);

    expect(error?.message).toMatch(/display_name/);
    expect(await count("insert_atomic_demo")).toBe(0);

    const [retryError, result] = await insert("insert_atomic_demo", [
      { display_name: "first" },
      { display_name: "second" },
    ]);

    expect(retryError).toBeNull();
    expect(result!.rows.map(({ display_name }) => display_name).sort()).toEqual(
      ["first", "second"],
    );

    const [stored] = await pool.query(
      "SELECT display_name FROM insert_atomic_demo ORDER BY id",
    );
    expect(stored).toEqual([
      { display_name: "first" },
      { display_name: "second" },
    ]);
  });

  it("doesn't report other rows as the new ones when reading them back returns the wrong number", async () => {
    const [error, result] = await insert("insert_composite_demo", [
      { id: 1, name: "new-1" },
      { name: "new-2" },
    ]);

    // Both rows were written; only the read-back is off, so the message says
    // so instead of returning three rows for two.
    expect(result).toBeUndefined();
    expect(error?.message).toMatch(/saved/i);
    // The table view treats these rows as saved, so they aren't saved twice.
    expect(error?.committed).toBe(true);
    expect(await count("insert_composite_demo")).toBe(3);
  });

  it("treats hostile column names and default expressions as data", async () => {
    const table = await getTable("insert_hostile_demo");
    const hostileColumn = "a`); drop table insert_hostile_demo;";

    expect(table.columns[hostileColumn]?.defaultValue).toBe(
      "<img src=x onerror=alert(1)>",
    );

    const [untouchedError, untouched] = await adapter.insert(
      { rows: [{}], table },
      {},
    );
    expect(untouchedError).toBeNull();
    expect(untouched!.rows[0]).toMatchObject({
      [hostileColumn]: "<img src=x onerror=alert(1)>",
      b: "');drop table insert_hostile_demo;--",
    });

    const [typedError] = await adapter.insert(
      {
        rows: [{ [hostileColumn]: "'); drop table insert_hostile_demo; --" }],
        table,
      },
      {},
    );
    expect(typedError).toBeNull();
    expect(await count("insert_hostile_demo")).toBe(2);
  });
});
