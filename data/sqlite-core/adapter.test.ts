import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

describe("sqlite-core/adapter", () => {
  let adapter: Adapter;
  let database: DatabaseSync;

  beforeAll(() => {
    database = new DatabaseSync(":memory:");
    const executor = createNodeSQLiteExecutor(database);
    adapter = createSQLiteAdapter({ executor });

    database.exec(`
        create table "animals" (
            "id" integer primary key,
            "name" varchar(255),
            "id_name" text GENERATED ALWAYS AS (printf('%d_%s', "id", "name")) VIRTUAL,
            "blob_data" blob,
            "score" real,
            "moshe" null,
            "yo" int,
            "tiny" tinyint,
            "small" smallint,
            "medium" mediumint,
            "big" bigint,
            "ubig" unsigned big int,
            "int2" int2,
            "int8" int8,
            "char20" character(20),
            "varying" varying character(255),
            "nchar" nchar(55),
            "native" native character(70),
            "nvarchar" nvarchar(100),
            "clob" clob,
            "double" double,
            "precision" double precision,
            "float" float,
            "numeric" numeric,
            "decimal" decimal(10, 5),
            "boolan" boolean,
            "date" date,
            "datetime" datetime
        );
        create table "users" (
            "id" integer primary key,
            "created_at" text,
            "role" text not null check (role in ('admin', 'maintainer', 'member')),
            "animal_id" integer,
            foreign key("animal_id") references "animals"("id")
        );
        create table "composite_pk" (
            "id" text,
            "name" text,
            "created_at" text default (datetime('now')),
            primary key ("id", "name")
        );
    `);
  });

  afterAll(() => {
    database.close();
  });

  describe("introspect", () => {
    it("should introspect the database correctly", async () => {
      const result = await adapter.introspect({});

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
                2,
                3,
                0,
                1,
                "table",
                "view",
                "main",
                "sqlite_%",
              ],
              "sql": "select "tl"."name", "ss"."sql", (select coalesce(json_group_array(json_object('default', "agg"."default", 'name', "agg"."name", 'pk', "agg"."pk", 'datatype', "agg"."datatype", 'fk_table', "agg"."fk_table", 'fk_column', "agg"."fk_column", 'computed', "agg"."computed", 'nullable', "agg"."nullable")), '[]') from (select "txi"."dflt_value" as "default", "txi"."name", "txi"."pk", "txi"."type" as "datatype", "fkl"."table" as "fk_table", "fkl"."to" as "fk_column", "txi"."hidden" in (?, ?) as "computed", "txi"."notnull" = ? as "nullable" from pragma_table_xinfo("tl"."name") as "txi" left join pragma_foreign_key_list("tl"."name") as "fkl" on "fkl"."from" = "txi"."name" where "txi"."hidden" != ?) as agg) as "columns" from pragma_table_list() as "tl" left join "sqlite_schema" as "ss" on "ss"."type" = "tl"."type" and "ss"."name" = "tl"."name" where "tl"."type" in (?, ?) and "tl"."schema" = ? and "tl"."name" not like ?",
              "transformations": {
                "columns": "json-parse",
              },
            },
            "schemas": {
              "main": {
                "name": "main",
                "tables": {
                  "animals": {
                    "columns": {
                      "big": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "bigint",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "big",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "blob_data": {
                        "datatype": {
                          "affinity": "BLOB",
                          "group": "raw",
                          "isArray": false,
                          "isNative": true,
                          "name": "BLOB",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "blob_data",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "boolan": {
                        "datatype": {
                          "affinity": "NUMERIC",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "boolean",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "boolan",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "char20": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "character(20)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "char20",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "clob": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "clob",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "clob",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "date": {
                        "datatype": {
                          "affinity": "NUMERIC",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "date",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "date",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "datetime": {
                        "datatype": {
                          "affinity": "NUMERIC",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "datetime",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "datetime",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "decimal": {
                        "datatype": {
                          "affinity": "NUMERIC",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "decimal(10, 5)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "decimal",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "double": {
                        "datatype": {
                          "affinity": "REAL",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "double",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "double",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "float": {
                        "datatype": {
                          "affinity": "REAL",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "float",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "float",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "id": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "INTEGER",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": true,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": false,
                        "pkPosition": 1,
                        "schema": "main",
                        "table": "animals",
                      },
                      "id_name": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": true,
                        "isRequired": false,
                        "name": "id_name",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "int2": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "int2",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "int2",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "int8": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "int8",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "int8",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "medium": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "mediumint",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "medium",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "moshe": {
                        "datatype": {
                          "affinity": "BLOB",
                          "group": "raw",
                          "isArray": false,
                          "isNative": true,
                          "name": "",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "moshe",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "name": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "varchar(255)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "name",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "native": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "native character(70)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "native",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "nchar": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "nchar(55)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "nchar",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "numeric": {
                        "datatype": {
                          "affinity": "NUMERIC",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "numeric",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "numeric",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "nvarchar": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "nvarchar(100)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "nvarchar",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "precision": {
                        "datatype": {
                          "affinity": "REAL",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "double precision",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "precision",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "score": {
                        "datatype": {
                          "affinity": "REAL",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "REAL",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "score",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "small": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "smallint",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "small",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "tiny": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "tinyint",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "tiny",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "ubig": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "unsigned big int",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "ubig",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "varying": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "varying character(255)",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "varying",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                      "yo": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "INT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "yo",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "animals",
                      },
                    },
                    "name": "animals",
                    "schema": "main",
                  },
                  "composite_pk": {
                    "columns": {
                      "created_at": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": "datetime('now')",
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "created_at",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "composite_pk",
                      },
                      "id": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": true,
                        "pkPosition": 1,
                        "schema": "main",
                        "table": "composite_pk",
                      },
                      "name": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "name",
                        "nullable": true,
                        "pkPosition": 2,
                        "schema": "main",
                        "table": "composite_pk",
                      },
                    },
                    "name": "composite_pk",
                    "schema": "main",
                  },
                  "users": {
                    "columns": {
                      "animal_id": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "INTEGER",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": "id",
                        "fkSchema": "main",
                        "fkTable": "animals",
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "animal_id",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "users",
                      },
                      "created_at": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "created_at",
                        "nullable": true,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "users",
                      },
                      "id": {
                        "datatype": {
                          "affinity": "INTEGER",
                          "group": "numeric",
                          "isArray": false,
                          "isNative": true,
                          "name": "INTEGER",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": true,
                        "isComputed": false,
                        "isRequired": false,
                        "name": "id",
                        "nullable": false,
                        "pkPosition": 1,
                        "schema": "main",
                        "table": "users",
                      },
                      "role": {
                        "datatype": {
                          "affinity": "TEXT",
                          "group": "string",
                          "isArray": false,
                          "isNative": true,
                          "name": "TEXT",
                          "options": [],
                          "schema": "main",
                        },
                        "defaultValue": null,
                        "fkColumn": null,
                        "fkSchema": null,
                        "fkTable": null,
                        "isAutoincrement": false,
                        "isComputed": false,
                        "isRequired": true,
                        "name": "role",
                        "nullable": false,
                        "pkPosition": null,
                        "schema": "main",
                        "table": "users",
                      },
                    },
                    "name": "users",
                    "schema": "main",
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
    it("stores date-like strings as text in NUMERIC-affinity date columns", async () => {
      database.exec('DELETE FROM "animals" WHERE "id" = 201');
      database.exec(`
        INSERT INTO "animals" ("id", "name", "datetime")
        VALUES (201, 'capybara', '2021-11-01 21:30:00')
      `);

      const [introspectionError, introspection] = await adapter.introspect({});

      expect(introspectionError).toBeNull();

      const table = introspection?.schemas.main?.tables?.animals;

      if (!table) {
        throw new Error("Expected main.animals table in introspection");
      }

      // date-like declared types are edited as text, not numbers.
      expect(table.columns.datetime?.datatype).toMatchObject({
        affinity: "NUMERIC",
        group: "string",
      });

      try {
        const [error, result] = await adapter.update(
          {
            changes: { datetime: "2021-11-01 22:30:00" },
            row: { id: 201 },
            table,
          },
          {},
        );

        expect(error).toBeNull();
        expect(result?.row).toEqual(
          expect.objectContaining({
            datetime: "2021-11-01 22:30:00",
            id: 201,
          }),
        );

        const stored = database
          .prepare(
            'SELECT "datetime", typeof("datetime") as "type" FROM "animals" WHERE "id" = 201',
          )
          .get() as { datetime: string; type: string };

        expect(stored).toEqual({
          datetime: "2021-11-01 22:30:00",
          type: "text",
        });
      } finally {
        database.exec('DELETE FROM "animals" WHERE "id" = 201');
      }
    });

    it("stores multi-line text with its line breaks exactly", async () => {
      // PRS-1239: the cell editor submits line breaks as stored (LF, CRLF
      // and a lone CR); SQLite must store them byte for byte.
      const multiLine =
        "\nline one\r\nline two\nline three\rline four\r\n日本 ✓\r";

      database.exec('DELETE FROM "animals" WHERE "id" = 202');
      database.exec(
        `INSERT INTO "animals" ("id", "name") VALUES (202, 'capybara')`,
      );

      const [introspectionError, introspection] = await adapter.introspect({});

      expect(introspectionError).toBeNull();

      const table = introspection?.schemas.main?.tables?.animals;

      if (!table) {
        throw new Error("Expected main.animals table in introspection");
      }

      try {
        const [error] = await adapter.update(
          { changes: { name: multiLine }, row: { id: 202 }, table },
          {},
        );

        expect(error).toBeNull();

        const stored = database
          .prepare(
            'SELECT "name", length(CAST("name" AS BLOB)) AS "bytes" FROM "animals" WHERE "id" = 202',
          )
          .get() as { bytes: number; name: string };

        expect(stored.name).toBe(multiLine);
        expect(stored.bytes).toBe(Buffer.byteLength(multiLine, "utf8"));
      } finally {
        database.exec('DELETE FROM "animals" WHERE "id" = 202');
      }
    });
  });

  describe("updateMany", () => {
    it("updates multiple rows through the transactional executor path", async () => {
      database.exec('DELETE FROM "users" WHERE "id" IN (101, 102)');
      database.exec(`
        INSERT INTO "users" ("id", "role")
        VALUES (101, 'member'), (102, 'maintainer')
      `);

      const [introspectionError, introspection] = await adapter.introspect({});

      expect(introspectionError).toBeNull();

      const table = introspection?.schemas.main?.tables?.users;

      expect(table).toBeDefined();

      if (!table) {
        throw new Error("Expected main.users table in introspection");
      }

      if (!adapter.updateMany) {
        throw new Error("Expected adapter.updateMany to be available");
      }

      try {
        const [error, result] = await adapter.updateMany(
          {
            table,
            updates: [
              {
                changes: { role: "admin" },
                row: {
                  animal_id: null,
                  created_at: null,
                  id: 101,
                  role: "member",
                },
                table,
              },
              {
                changes: { role: "member" },
                row: {
                  animal_id: null,
                  created_at: null,
                  id: 102,
                  role: "maintainer",
                },
                table,
              },
            ],
          },
          {},
        );

        expect(error).toBeNull();
        expect(result?.queries).toHaveLength(2);
        expect(result?.rows).toEqual([
          expect.objectContaining({ id: 101, role: "admin" }),
          expect.objectContaining({ id: 102, role: "member" }),
        ]);

        const rows = database
          .prepare(
            'SELECT "id", "role" FROM "users" WHERE "id" IN (101, 102) ORDER BY "id"',
          )
          .all() as { id: number; role: string }[];

        expect(rows).toEqual([
          { id: 101, role: "admin" },
          { id: 102, role: "member" },
        ]);
      } finally {
        database.exec('DELETE FROM "users" WHERE "id" IN (101, 102)');
      }
    });
  });
});
