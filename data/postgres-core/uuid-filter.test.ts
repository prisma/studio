import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, ColumnFilter, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

// Postgres stores and compares any 8-4-4-4-12 hex string as a `uuid`,
// whatever its version and variant bits say (PRS-1280).
const ROWS = [
  { id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", label: "v4" },
  { id: "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60", label: "v7" },
  { id: "00000000-0000-0000-0000-000000000000", label: "nil" },
  { id: "ffffffff-ffff-ffff-ffff-ffffffffffff", label: "max" },
  { id: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", label: "uppercase" },
  { id: "12345678-1234-0234-c234-123456789abc", label: "non-rfc" },
] as const;

describe("postgres-core uuid filtering and search", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  let table: Table;

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create table "public"."uuid_rows" ("id" uuid primary key, "label" text not null);
      insert into "public"."uuid_rows" ("id", "label") values
      ${ROWS.map((row) => `('${row.id}', '${row.label}')`).join(",\n")};
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.public!.tables.uuid_rows!;
    // Booting PGlite can take well over the default 10 s hook timeout when the
    // whole suite runs in parallel.
  }, 120_000);

  afterAll(async () => {
    await pglite.close();
  });

  async function labelsFor(args: {
    filter?: Pick<ColumnFilter, "operator" | "value">;
    search?: string;
  }): Promise<string[]> {
    const [error, result] = await adapter.query(
      {
        filter: {
          after: "and",
          filters: args.filter
            ? [
                {
                  after: "and",
                  column: "id",
                  id: "uuid-filter",
                  kind: "ColumnFilter",
                  ...args.filter,
                },
              ]
            : [],
          id: "root",
          kind: "FilterGroup",
        },
        fullTableSearchTerm: args.search,
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();

    return (result?.rows ?? []).map((row) => String(row.label)).sort();
  }

  it.each([
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["non-rfc", "12345678-1234-0234-c234-123456789abc"],
    ["uppercase", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
    ["nil", "  00000000-0000-0000-0000-000000000000  "],
  ])("an id = filter finds the %s row for %j", async (label, value) => {
    await expect(
      labelsFor({ filter: { operator: "=", value } }),
    ).resolves.toEqual([label]);
  });

  it("an id != filter excludes the uppercase-typed row", async () => {
    await expect(
      labelsFor({
        filter: {
          operator: "!=",
          value: "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11",
        },
      }),
    ).resolves.toEqual(["max", "nil", "non-rfc", "v4", "v7"]);
  });

  it.each([
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["uppercase", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
  ])("full-table search finds the %s row for %j", async (label, value) => {
    await expect(labelsFor({ search: value })).resolves.toEqual([label]);
  });
});
