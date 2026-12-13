import { describe, expect, it } from "vitest";

import type { AdapterIntrospectResult, Column } from "../adapter";
import { matchPayloadEntities } from "./entity-links";
import { joinPayloadPath } from "./history-search";

function makeColumn(
  table: string,
  name: string,
  opts: {
    fkColumn?: string | null;
    fkSchema?: string | null;
    fkTable?: string | null;
    format: string;
    group: Column["datatype"]["group"];
    pkPosition?: number | null;
    typeName: string;
  },
): Column {
  return {
    datatype: {
      format: opts.format,
      group: opts.group,
      isArray: false,
      isNative: true,
      name: opts.typeName,
      options: [],
      schema: "pg_catalog",
    },
    defaultValue: null,
    fkColumn: opts.fkColumn ?? null,
    fkSchema: opts.fkSchema ?? null,
    fkTable: opts.fkTable ?? null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: true,
    name,
    nullable: false,
    pkPosition: opts.pkPosition ?? null,
    schema: "public",
    table,
  };
}

const INTROSPECTION: AdapterIntrospectResult = {
  filterOperators: ["="],
  query: { parameters: [], sql: "" },
  schemas: {
    public: {
      name: "public",
      tables: {
        customers: {
          columns: {
            id: {
              datatype: {
                format: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
                group: "raw",
                isArray: false,
                isNative: true,
                name: "uuid",
                options: [],
                schema: "pg_catalog",
              },
              defaultValue: null,
              fkColumn: null,
              fkSchema: null,
              fkTable: null,
              isAutoincrement: false,
              isComputed: false,
              isRequired: true,
              name: "id",
              nullable: false,
              pkPosition: 1,
              schema: "public",
              table: "customers",
            },
          },
          name: "customers",
          schema: "public",
        },
        orders: {
          columns: {
            buyer_id: {
              datatype: {
                format: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
                group: "raw",
                isArray: false,
                isNative: true,
                name: "uuid",
                options: [],
                schema: "pg_catalog",
              },
              defaultValue: null,
              fkColumn: "id",
              fkSchema: "public",
              fkTable: "customers",
              isAutoincrement: false,
              isComputed: false,
              isRequired: true,
              name: "buyer_id",
              nullable: false,
              pkPosition: null,
              schema: "public",
              table: "orders",
            },
            id: {
              datatype: {
                format: "int4",
                group: "numeric",
                isArray: false,
                isNative: true,
                name: "int4",
                options: [],
                schema: "pg_catalog",
              },
              defaultValue: null,
              fkColumn: null,
              fkSchema: null,
              fkTable: null,
              isAutoincrement: true,
              isComputed: false,
              isRequired: true,
              name: "id",
              nullable: false,
              pkPosition: 1,
              schema: "public",
              table: "orders",
            },
          },
          name: "orders",
          schema: "public",
        },
      },
    },
  },
  timezone: "UTC",
};

describe("matchPayloadEntities", () => {
  it("matches PK/FK payload fields and workflowId prefixes while rejecting datatype mismatches", () => {
    const validUuid = "550e8400-e29b-41d4-a716-446655440000";
    const matches = matchPayloadEntities({
      introspection: INTROSPECTION,
      values: [
        {
          source: "input",
          value: {
            buyerId: validUuid,
            customerId: "not-a-uuid",
            nested: { order_id: "not-an-int" },
            orderId: 42,
          },
        },
      ],
      workflowId: "order-42",
    });

    expect(matches).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "orders",
        value: "42",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath("", "buyerId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "customers",
        value: validUuid,
      },
      {
        column: "id",
        jsonPath: joinPayloadPath("", "orderId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "42",
      },
    ]);
  });

  it("supports underscore separators in workflowId without breaking multi-word prefixes or UUIDs", () => {
    const validUuid = "550e8400-e29b-41d4-a716-446655440000";
    const schema: AdapterIntrospectResult = {
      ...INTROSPECTION,
      schemas: {
        public: {
          name: "public",
          tables: {
            ...INTROSPECTION.schemas.public!.tables,
            purchase_orders: {
              columns: {
                id: makeColumn("purchase_orders", "id", {
                  format: "int4",
                  group: "numeric",
                  pkPosition: 1,
                  typeName: "int4",
                }),
              },
              name: "purchase_orders",
              schema: "public",
            },
          },
        },
      },
    };

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [],
        workflowId: "order_42",
      }),
    ).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "orders",
        value: "42",
      },
    ]);

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [],
        workflowId: "purchase_order_99",
      }),
    ).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "purchase_orders",
        value: "99",
      },
    ]);

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [],
        workflowId: `customer_${validUuid}`,
      }),
    ).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "customers",
        value: validUuid,
      },
    ]);
  });

  it("singularizes names such as cases and houses accurately", () => {
    const schema: AdapterIntrospectResult = {
      filterOperators: ["="],
      query: { parameters: [], sql: "" },
      schemas: {
        public: {
          name: "public",
          tables: {
            cases: {
              columns: {
                id: makeColumn("cases", "id", {
                  format: "int4",
                  group: "numeric",
                  pkPosition: 1,
                  typeName: "int4",
                }),
              },
              name: "cases",
              schema: "public",
            },
            houses: {
              columns: {
                id: makeColumn("houses", "id", {
                  format: "int4",
                  group: "numeric",
                  pkPosition: 1,
                  typeName: "int4",
                }),
              },
              name: "houses",
              schema: "public",
            },
          },
        },
      },
      timezone: "UTC",
    };

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [{ source: "input", value: { caseId: 42, houseId: 7 } }],
        workflowId: "case-42",
      }),
    ).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "cases",
        value: "42",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath("", "caseId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "cases",
        value: "42",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath("", "houseId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "houses",
        value: "7",
      },
    ]);

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [],
        workflowId: "house_7",
      }),
    ).toEqual([
      {
        column: "id",
        operator: "=",
        schema: "public",
        source: "workflowId",
        table: "houses",
        value: "7",
      },
    ]);
  });

  it("rejects text primary keys with surrounding whitespace instead of trimming them", () => {
    const schema: AdapterIntrospectResult = {
      filterOperators: ["="],
      query: { parameters: [], sql: "" },
      schemas: {
        public: {
          name: "public",
          tables: {
            customers: {
              columns: {
                id: makeColumn("customers", "id", {
                  format: "text",
                  group: "string",
                  pkPosition: 1,
                  typeName: "text",
                }),
              },
              name: "customers",
              schema: "public",
            },
          },
        },
      },
      timezone: "UTC",
    };

    expect(
      matchPayloadEntities({
        introspection: schema,
        values: [
          {
            source: "input",
            value: {
              exact: { customerId: "acme" },
              trailingSpace: { customerId: "acme " },
            },
          },
        ],
        workflowId: "customer-acme ",
      }),
    ).toEqual([
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", "exact"), "customerId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "customers",
        value: "acme",
      },
    ]);
  });

  it("encodes canonical payload paths so dotted keys and numeric keys never collide with nested paths or arrays", () => {
    const matches = matchPayloadEntities({
      introspection: INTROSPECTION,
      values: [
        {
          source: "input",
          value: {
            "0": { orderId: 3 },
            "a.b": { orderId: 1 },
            a: { b: { orderId: 2 } },
          },
        },
        {
          source: "arrayInput",
          value: [{ orderId: 4 }],
        },
      ],
      workflowId: "wf-no-prefix",
    });

    const paths = matches.map((m) => m.jsonPath);
    expect(new Set(paths).size).toBe(paths.length);
    expect(matches).toEqual([
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", "0"), "orderId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "3",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", "a.b"), "orderId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "1",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(
          joinPayloadPath(joinPayloadPath("", "a"), "b"),
          "orderId",
        ),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "2",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", 0), "orderId"),
        operator: "=",
        schema: "public",
        source: "arrayInput",
        table: "orders",
        value: "4",
      },
    ]);
  });

  it("rejects unsafe numeric primary keys while still linking exact decimal bigint strings", () => {
    const matches = matchPayloadEntities({
      introspection: INTROSPECTION,
      values: [
        {
          source: "input",
          value: {
            bigintString: { orderId: "9007199254740993" },
            floatNum: { orderId: 42.5 },
            infiniteNum: { orderId: Number.POSITIVE_INFINITY },
            maxSafeNum: { orderId: Number.MAX_SAFE_INTEGER },
            minSafeNum: { orderId: Number.MIN_SAFE_INTEGER },
            nanNum: { orderId: Number.NaN },
            negativeBigintString: { orderId: "-9223372036854775808" },
            negativeUnsafeNum: { orderId: Number.MIN_SAFE_INTEGER - 1 },
            unsafeRoundedNum: { orderId: Number.MAX_SAFE_INTEGER + 1 },
          },
        },
      ],
      workflowId: "wf-bigint-check",
    });

    expect(matches).toEqual([
      {
        column: "id",
        jsonPath: joinPayloadPath(
          joinPayloadPath("", "bigintString"),
          "orderId",
        ),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "9007199254740993",
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", "maxSafeNum"), "orderId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: String(Number.MAX_SAFE_INTEGER),
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(joinPayloadPath("", "minSafeNum"), "orderId"),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: String(Number.MIN_SAFE_INTEGER),
      },
      {
        column: "id",
        jsonPath: joinPayloadPath(
          joinPayloadPath("", "negativeBigintString"),
          "orderId",
        ),
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "-9223372036854775808",
      },
    ]);
  });
});
