import { describe, expect, it } from "vitest";

import type { AdapterIntrospectResult } from "../adapter";
import { matchPayloadEntities } from "./entity-links";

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
        jsonPath: "buyerId",
        operator: "=",
        schema: "public",
        source: "input",
        table: "customers",
        value: validUuid,
      },
      {
        column: "id",
        jsonPath: "orderId",
        operator: "=",
        schema: "public",
        source: "input",
        table: "orders",
        value: "42",
      },
    ]);
  });
});
