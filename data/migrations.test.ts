import { describe, expect, it, vi } from "vitest";

import type { Executor } from "./executor";
import { canShowSchemaChange } from "./migration-contracts";
import { parseLedgerRows, readRecordedSchema } from "./migrations";
import {
  LEGACY_PRISMA_TABLES_SCHEMA,
  PRISMA_LEDGER_COLUMNS,
  PRISMA_TABLES_SCHEMA,
} from "./prisma-tables-schema";

function probedRows(
  schema: string,
  { contract }: { contract: boolean },
): Record<string, unknown>[] {
  return [
    ...PRISMA_LEDGER_COLUMNS.map((column) => ({
      schema_name: schema,
      table_name: "ledger",
      column_name: column,
    })),
    ...(contract
      ? [{ schema_name: schema, table_name: "contract", column_name: null }]
      : []),
  ];
}

describe.each([
  { schema: PRISMA_TABLES_SCHEMA },
  { schema: LEGACY_PRISMA_TABLES_SCHEMA },
])("Prisma's tables in the $schema schema", ({ schema }) => {
  it("uses the current app ledger row even when its snapshot is missing", async () => {
    const execute = vi
      .fn<Executor["execute"]>()
      .mockResolvedValueOnce([null, probedRows(schema, { contract: true })])
      .mockResolvedValueOnce([
        null,
        [
          {
            id: 9,
            space: "app",
            destination_core_hash: "sha256:current",
            contract_json_after: null,
          },
        ],
      ]);
    const [error, recorded] = await readRecordedSchema({
      execute: execute as Executor["execute"],
    });
    expect(error).toBeNull();
    expect(recorded).toMatchObject({
      status: "missing-snapshot",
      coreHash: "sha256:current",
      contract: null,
    });
    const sql = execute.mock.calls[1]?.[0].sql;
    expect(sql).toContain(`from "${schema}"."ledger" l`);
    expect(sql).toContain(`left join "${schema}"."contract" c`);
    expect(sql).toContain("where l.\"space\" = 'app'");
    expect(sql).toContain('order by l."id" desc limit 1');
  });

  it("reports a ledger without a contract store once it has an app migration", async () => {
    const execute = vi
      .fn<Executor["execute"]>()
      .mockResolvedValueOnce([null, probedRows(schema, { contract: false })])
      .mockResolvedValueOnce([
        null,
        [{ id: 3, space: "app", destination_core_hash: "sha256:current" }],
      ]);
    expect(
      await readRecordedSchema({ execute: execute as Executor["execute"] }),
    ).toMatchObject([
      null,
      { status: "no-contract-store", coreHash: "sha256:current" },
    ]);
    const sql = execute.mock.calls[1]?.[0].sql;
    expect(sql).toContain(`from "${schema}"."ledger" l`);
    expect(sql).not.toContain('"contract"');
  });

  it("reports an empty ledger, not a missing contract store, when there is no app migration", async () => {
    const execute = vi
      .fn<Executor["execute"]>()
      .mockResolvedValueOnce([null, probedRows(schema, { contract: false })])
      .mockResolvedValueOnce([null, []]);
    expect(
      await readRecordedSchema({ execute: execute as Executor["execute"] }),
    ).toMatchObject([null, { status: "empty" }]);
  });

  it("reports an unreadable destination contract as a missing snapshot", async () => {
    const execute = vi
      .fn<Executor["execute"]>()
      .mockResolvedValueOnce([null, probedRows(schema, { contract: true })])
      .mockResolvedValueOnce([
        null,
        [
          {
            id: 9,
            space: "app",
            destination_core_hash: "sha256:current",
            contract_json_after: { models: { User: {} } },
          },
        ],
      ]);
    expect(
      await readRecordedSchema({ execute: execute as Executor["execute"] }),
    ).toMatchObject([
      null,
      {
        status: "missing-snapshot",
        coreHash: "sha256:current",
        contract: null,
      },
    ]);
  });
});

it("reports no contract store when prisma has a ledger without one, even if prisma_contract has both", async () => {
  const execute = vi
    .fn<Executor["execute"]>()
    .mockResolvedValueOnce([
      null,
      [
        ...probedRows(PRISMA_TABLES_SCHEMA, { contract: false }),
        ...probedRows(LEGACY_PRISMA_TABLES_SCHEMA, { contract: true }),
      ],
    ])
    .mockResolvedValueOnce([
      null,
      [{ id: 1, space: "app", destination_core_hash: "sha256:current" }],
    ]);
  expect(
    await readRecordedSchema({ execute: execute as Executor["execute"] }),
  ).toMatchObject([null, { status: "no-contract-store" }]);
  expect(execute.mock.calls[1]?.[0].sql).toContain(
    `from "${PRISMA_TABLES_SCHEMA}"."ledger" l`,
  );
});

it("does not query absent migration tables", async () => {
  const execute = vi.fn<Executor["execute"]>().mockResolvedValue([null, []]);
  expect(
    await readRecordedSchema({ execute: execute as Executor["execute"] }),
  ).toEqual([
    null,
    { status: "no-ledger", contract: null, coreHash: null, appliedAt: null },
  ]);
  expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps database failures distinct from an empty schema", async () => {
  const error = new Error("Connection unavailable");
  const execute = vi.fn<Executor["execute"]>().mockResolvedValue([error]);
  expect(
    await readRecordedSchema({ execute: execute as Executor["execute"] }),
  ).toEqual([error]);
});

const readable = { domain: { namespaces: { public: { models: {} } } } };

describe("parseLedgerRows", () => {
  it.each([null, undefined, "", "empty", "sha256:empty"])(
    "reads an origin recorded as %j as a baseline",
    (origin) => {
      const [migration] = parseLedgerRows([
        { id: 1, origin_core_hash: origin, contract_json_after: readable },
      ]);
      expect(migration?.fromHash).toBeNull();
      expect(migration && canShowSchemaChange(migration)).toBe(true);
    },
  );

  it("keeps a real origin hash", () => {
    const [migration] = parseLedgerRows([
      { id: 1, origin_core_hash: "sha256:abc" },
    ]);
    expect(migration?.fromHash).toBe("sha256:abc");
  });

  it.each([
    { case: "a document without domain namespaces", value: { models: {} } },
    { case: "invalid JSON text", value: "{not json" },
    { case: "a JSON array", value: "[]" },
    { case: "a number", value: 3 },
  ])("treats $case as an unavailable contract", ({ value }) => {
    const [migration] = parseLedgerRows([
      { id: 1, contract_json_before: value, contract_json_after: value },
    ]);
    expect(migration?.contractBefore).toBeNull();
    expect(migration?.contractAfter).toBeNull();
  });

  it("keeps a readable contract with no models, whether stored as JSON text or jsonb", () => {
    const [migration] = parseLedgerRows([
      {
        id: 1,
        contract_json_before: JSON.stringify(readable),
        contract_json_after: readable,
      },
    ]);
    expect(migration?.contractBefore).toEqual(readable);
    expect(migration?.contractAfter).toEqual(readable);
  });
});

describe("canShowSchemaChange", () => {
  it.each([
    { fromHash: "sha256:a", before: readable, after: readable, shown: true },
    { fromHash: null, before: null, after: readable, shown: true },
    { fromHash: "sha256:a", before: readable, after: null, shown: false },
    { fromHash: "sha256:a", before: null, after: readable, shown: false },
    { fromHash: "sha256:a", before: null, after: null, shown: false },
    { fromHash: null, before: null, after: null, shown: false },
  ])(
    "origin $fromHash with before $before and after $after: $shown",
    ({ fromHash, before, after, shown }) => {
      expect(
        canShowSchemaChange({
          fromHash,
          contractBefore: before,
          contractAfter: after,
        }),
      ).toBe(shown);
    },
  );
});
