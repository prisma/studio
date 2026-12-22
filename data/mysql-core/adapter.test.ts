import {
  createPool,
  type Pool,
  type ResultSetHeader,
  type RowDataPacket,
} from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

function getMysqlTestUrl(): string {
  if (!MYSQL_TEST_URL) {
    throw new Error(
      "STUDIO_MYSQL_TEST_URL is required for MySQL integration tests",
    );
  }

  return MYSQL_TEST_URL;
}

describeMysql("mysql-core/adapter", () => {
  let adapter: Adapter;
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(getMysqlTestUrl());
    const executor = createMySQL2Executor(pool);
    adapter = createMySQLAdapter({ executor });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS animals (
        id INT AUTO_INCREMENT PRIMARY KEY,
        uuid BINARY(16) DEFAULT (UUID_TO_BIN(UUID())),
        name VARCHAR(255),
        id_name TEXT GENERATED ALWAYS AS (CONCAT(HEX(uuid), '-', name)) STORED
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        created_at TIMESTAMP,
        role ENUM('admin', 'maintainer', 'member') NOT NULL,
        animal_id INT,
        CONSTRAINT fk_animal FOREIGN KEY (animal_id) REFERENCES animals(id)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS composite_pk (
        id CHAR(36) DEFAULT (UUID()),
        name TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id, name(100))
      )
    `);
  });

  afterAll(async () => {
    await pool.query("DROP TABLE IF EXISTS composite_pk");
    await pool.query("DROP TABLE IF EXISTS users");
    await pool.query("DROP TABLE IF EXISTS animals");
    await pool.end();
  });

  describe("introspect", () => {
    it("reports the database it is connected to", async () => {
      const [[{ name }]] = (await pool.query("select database() as name")) as [
        [{ name: string }],
        unknown,
      ];
      const [error, introspection] = await adapter.introspect({});

      expect(error).toBeNull();
      expect(introspection?.databaseName).toBe(name);
    });

    it("should introspect the database correctly", async () => {
      const [error, introspection] = await adapter.introspect({});
      // Asserted on its own above: the name depends on the test server
      // (`studio` on MySQL, the keyspace shard name on Vitess).
      const { databaseName: _databaseName, ...rest } = introspection ?? {};
      const result = [error, introspection ? rest : introspection];

      expect(result).toMatchInlineSnapshot(`
        [
          null,
          {
            "filterOperators": [
              "=",
              "!=",
              ">",
              ">=",
              "<",
              "<=",
              "is",
              "is not",
              "like",
              "not like",
            ],
            "query": {
              "parameters": [
                "auto_increment",
                "on update CURRENT_TIMESTAMP",
                "STORED GENERATED",
                "VIRTUAL GENERATED",
                "YES",
                "PRIMARY",
                "BASE TABLE",
                "VIEW",
              ],
              "sql": "with \`cols\` as (select \`c\`.\`COLUMN_DEFAULT\` as \`default\`, \`c\`.\`COLUMN_NAME\` as \`name\`, \`c\`.\`COLUMN_TYPE\` as \`datatype\`, \`c\`.\`ORDINAL_POSITION\` as \`position\`, \`c\`.\`TABLE_NAME\`, \`kcu\`.\`REFERENCED_TABLE_NAME\` as \`fk_table\`, \`kcu\`.\`REFERENCED_COLUMN_NAME\` as \`fk_column\`, \`pk_kcu\`.\`ORDINAL_POSITION\` as \`pk\`, \`c\`.\`EXTRA\` = ? as \`autoincrement\`, \`c\`.\`EXTRA\` in (?, ?, ?) as \`computed\`, \`c\`.\`IS_NULLABLE\` = ? as \`nullable\` from \`information_schema\`.\`columns\` as \`c\` left join \`information_schema\`.\`KEY_COLUMN_USAGE\` as \`kcu\` on \`kcu\`.\`TABLE_SCHEMA\` = database() and \`kcu\`.\`TABLE_NAME\` = \`c\`.\`TABLE_NAME\` and \`kcu\`.\`COLUMN_NAME\` = \`c\`.\`COLUMN_NAME\` and \`kcu\`.\`POSITION_IN_UNIQUE_CONSTRAINT\` is not null left join \`information_schema\`.\`KEY_COLUMN_USAGE\` as \`pk_kcu\` on \`pk_kcu\`.\`TABLE_SCHEMA\` = database() and \`pk_kcu\`.\`TABLE_NAME\` = \`c\`.\`TABLE_NAME\` and \`pk_kcu\`.\`COLUMN_NAME\` = \`c\`.\`COLUMN_NAME\` and \`pk_kcu\`.\`CONSTRAINT_NAME\` = ? where \`c\`.\`TABLE_SCHEMA\` = database()) select database() as \`schema\`, \`t\`.\`TABLE_NAME\` as \`name\`, \`t\`.\`TABLE_TYPE\` as \`type\`, json_arrayagg(json_object('autoincrement', \`c\`.\`autoincrement\`, 'computed', \`c\`.\`computed\`, 'datatype', \`c\`.\`datatype\`, 'default', \`c\`.\`default\`, 'fk_column', \`c\`.\`fk_column\`, 'fk_table', \`c\`.\`fk_table\`, 'name', \`c\`.\`name\`, 'position', \`c\`.\`position\`, 'pk', \`c\`.\`pk\`, 'nullable', \`c\`.\`nullable\`)) as \`columns\` from \`information_schema\`.\`tables\` as \`t\` inner join \`cols\` as \`c\` on \`c\`.\`TABLE_NAME\` = \`t\`.\`TABLE_NAME\` where \`t\`.\`TABLE_SCHEMA\` = database() and \`t\`.\`TABLE_TYPE\` in (?, ?) group by database(), \`t\`.\`TABLE_NAME\`, \`t\`.\`TABLE_TYPE\` order by \`t\`.\`TABLE_SCHEMA\`, \`t\`.\`TABLE_NAME\`, \`t\`.\`TABLE_TYPE\`",
              "transformations": undefined,
            },
            "schemas": {
              "vt_studio_0": {
                "name": "vt_studio_0",
                "tables": {
                  "animals": {
                    "columns": {
                      "id": {
                        "datatype": {
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "int",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": true,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": false,
                        "pkPosition": 1,
                        "schema": "vt_studio_0",
                        "table": "animals",
                      },
                      "id_name": {
                        "datatype": {
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "text",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": true,
                        "isRequired": false,
                        "name": "id_name",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "animals",
                      },
                      "name": {
                        "datatype": {
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "varchar",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "name",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "animals",
                      },
                      "uuid": {
                        "datatype": {
                          "byteLength": 16,
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "binary",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": "uuid_to_bin(uuid())",
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "uuid",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "animals",
                      },
                    },
                    "name": "animals",
                    "schema": "vt_studio_0",
                  },
                  "composite_pk": {
                    "columns": {
                      "created_at": {
                        "datatype": {
                          "format": "YYYY-MM-DD HH:mm:ss.SSS",
                          "group": "datetime",
                          "isArray": false,
                          "isNative": true,
                          "name": "timestamp",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": "CURRENT_TIMESTAMP",
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "created_at",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "composite_pk",
                      },
                      "id": {
                        "datatype": {
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "char",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": "uuid()",
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": false,
                        "pkPosition": 1,
                        "schema": "vt_studio_0",
                        "table": "composite_pk",
                      },
                      "name": {
                        "datatype": {
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "text",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": true,
                        "name": "name",
                        "nullable": false,
                        "pkPosition": 2,
                        "schema": "vt_studio_0",
                        "table": "composite_pk",
                      },
                    },
                    "name": "composite_pk",
                    "schema": "vt_studio_0",
                  },
                  "users": {
                    "columns": {
                      "animal_id": {
                        "datatype": {
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "int",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": "id",
                        "fkSchema": "vt_studio_0",
                        "fkTable": "animals",
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "animal_id",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "users",
                      },
                      "created_at": {
                        "datatype": {
                          "format": "YYYY-MM-DD HH:mm:ss.SSS",
                          "group": "datetime",
                          "isArray": false,
                          "isNative": true,
                          "name": "timestamp",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "created_at",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "users",
                      },
                      "id": {
                        "datatype": {
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "int",
                          "options": [],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": true,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": false,
                        "pkPosition": 1,
                        "schema": "vt_studio_0",
                        "table": "users",
                      },
                      "role": {
                        "datatype": {
                          "group": "enum",
                          "isArray": false,
                          "isNative": true,
                          "name": "enum",
                          "options": [
                            "admin",
                            "maintainer",
                            "member",
                          ],
                          "schema": "vt_studio_0",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": "vt_studio_0",
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": true,
                        "name": "role",
                        "nullable": false,
                        "pkPosition": null,
                        "schema": "vt_studio_0",
                        "table": "users",
                      },
                    },
                    "name": "users",
                    "schema": "vt_studio_0",
                  },
                },
              },
            },
            "timezone": "UTC",
          },
        ]
      `);
    });
  });

  describe("update", () => {
    it("stores multi-line text with its line breaks exactly", async () => {
      // PRS-1239: the cell editor submits line breaks as stored (LF, CRLF
      // and a lone CR); MySQL must store them byte for byte.
      const multiLine =
        "\nline one\r\nline two\nline three\rline four\r\n日本 ✓\r";
      const [inserted] = await pool.query<ResultSetHeader>(
        "INSERT INTO animals (name) VALUES ('capybara')",
      );
      const id = inserted.insertId;

      try {
        const [introspectionError, introspection] = await adapter.introspect(
          {},
        );

        expect(introspectionError).toBeNull();

        const introspectedTable = Object.values(
          introspection?.schemas ?? {},
        ).find((schema) => schema.tables.animals)?.tables.animals;

        if (!introspectedTable) {
          throw new Error("Expected the animals table in introspection");
        }

        // The Vitess test server reports its shard database (`vt_studio_0`)
        // in introspection, but only accepts the logical database name in
        // queries, so write through the connection's own database.
        const [[connection]] = await pool.query<RowDataPacket[]>(
          "SELECT DATABASE() AS name",
        );
        const table = {
          ...introspectedTable,
          schema: String(connection?.name),
        };

        const [error] = await adapter.update(
          { changes: { name: multiLine }, row: { id }, table },
          {},
        );

        expect(error).toBeNull();

        const [rows] = await pool.query<RowDataPacket[]>(
          "SELECT name, OCTET_LENGTH(name) AS bytes FROM animals WHERE id = ?",
          [id],
        );

        expect(rows[0]?.name).toBe(multiLine);
        expect(Number(rows[0]?.bytes)).toBe(
          Buffer.byteLength(multiLine, "utf8"),
        );
      } finally {
        await pool.query("DELETE FROM animals WHERE id = ?", [id]);
      }
    });
  });
});
